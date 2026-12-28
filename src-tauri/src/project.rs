use crate::{engine::Settings, Store};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

pub fn extension(p: &Path, ext: &str) -> bool {
    p.extension().is_some_and(|s| s.eq_ignore_ascii_case(ext))
}
pub fn supported(p: &Path) -> bool {
    extension(p, "sl2") || extension(p, "geojson")
}

fn relative(base: &Path, file: &Path) -> PathBuf {
    let mut root = base;
    let mut out = PathBuf::new();
    loop {
        if let Ok(tail) = file.strip_prefix(root) {
            return out.join(tail);
        }
        if let Some(p) = root.parent() {
            root = p;
            out.push("..")
        } else {
            return file.file_name().unwrap().into();
        }
    }
}

// A quick source identity check, independent of filenames or modification dates.
fn fingerprint(file: &Path) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = fs::File::open(file).map_err(|e| e.to_string())?;
    let n = f.metadata().map_err(|e| e.to_string())?.len();
    let mut h = 0xcbf29ce484222325u64;
    let mut buf = vec![0; 4096.min(n as usize)];
    for offset in [0, (n - buf.len() as u64) / 2, n - buf.len() as u64] {
        f.seek(SeekFrom::Start(offset))
            .and_then(|_| f.read_exact(&mut buf))
            .map_err(|e| e.to_string())?;
        for &v in &buf {
            h = (h ^ u64::from(v)).wrapping_mul(0x100000001b3)
        }
    }
    Ok(format!("{n}-{h:016x}"))
}
fn resolve(path: &Path) -> Result<(PathBuf, Value), String> {
    if extension(path, "sl2") {
        return Ok((path.into(), Value::Null));
    }
    if !extension(path, "geojson") || !path.is_file() {
        return Err("Choose a .sl2 or a project .geojson".into());
    }
    if path.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 * 1024 {
        return Err("Project exceeds 128 MB".into());
    }
    let mut doc: Value = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let mut project = doc["sidescan"].take();
    if doc["type"] != "FeatureCollection" || project["version"] != 1 || !doc["features"].is_array()
    {
        return Err("Choose a sidescan project GeoJSON".into());
    }
    let src = PathBuf::from(project["source"].as_str().ok_or("Missing source")?);
    let filename = src.file_name().ok_or("Missing log filename")?;
    let dir = path.parent().unwrap();
    let matches = |p: &Path| {
        extension(p, "sl2") && p.is_file() && fingerprint(p).is_ok_and(|v| project["identity"] == v)
    };
    let file = if let Some(p) = [dir.join(filename), dir.join(&src)]
        .into_iter()
        .find(|p| matches(p))
    {
        p
    } else {
        let chosen = rfd::FileDialog::new()
            .set_title(format!("Locate {}", filename.to_string_lossy()))
            .add_filter("Original recording", &["sl2"])
            .pick_file()
            .ok_or("Project needs its original SL2 recording")?;
        if !matches(&chosen) {
            return Err("Recording does not match this project".into());
        }
        chosen
    };
    project["contacts"] = Value::Array(
        doc["features"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .filter(|v| v["geometry"]["type"] == "Point")
            .map(|v| v.take())
            .collect(),
    );
    Ok((file.canonicalize().map_err(|e| e.to_string())?, project))
}
#[tauri::command]
pub async fn pending_log(app: AppHandle) -> Result<Option<Value>, String> {
    let store = app.state::<Store>();
    let Some(input) = store.next.lock().unwrap().take() else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move||{
 let (path,project)=resolve(&input)?;
 let meta=path.metadata().map_err(|e|e.to_string())?;
 if !meta.is_file(){return Err("Choose a regular file".into())}
 let info=json!({"name":path.file_name().unwrap().to_string_lossy(),"size":meta.len(),"streaming":crate::engine::is_cloud(&meta),"project":project});
 *app.state::<Store>().pending.lock().unwrap()=Some((path,!project.is_null()));
 Ok(Some(info))
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn save_project(
    app: AppHandle,
    id: u64,
    mut view: Value,
    contacts: Vec<Value>,
    limits: [usize; 2],
    o: Settings,
) -> Result<bool, String> {
    let store = app.state::<Store>();
    let session = store.get(id)?;
    let source = store
        .source
        .lock()
        .unwrap()
        .clone()
        .filter(|x| x.0 == id)
        .ok_or("Wait for the complete log")?
        .1;
    tauri::async_runtime::spawn_blocking(move || {
        let default = format!("{}.geojson", source.file_stem().unwrap().to_string_lossy());
        let Some(mut path) = rfd::FileDialog::new()
            .set_file_name(default)
            .add_filter("GeoJSON project", &["geojson"])
            .save_file()
        else {
            return Ok(false);
        };
        if path.extension().is_none() {
            path.set_extension("geojson");
        }
        if !extension(&path, "geojson") {
            return Err("Choose a .geojson filename".into());
        }
        view["version"] = json!(1);
        view["source"] = json!(relative(path.parent().unwrap(), &source)
            .to_string_lossy()
            .replace('\\', "/"));
        view["identity"] = json!(fingerprint(&source)?);
        let mut features = session.footprints(&o, limits);
        for f in &mut features {
            f["properties"]["file"] = json!(source.file_name().unwrap().to_string_lossy());
        }
        features.extend(contacts);
        let data = serde_json::to_vec(
            &json!({"type":"FeatureCollection","sidescan":view,"features":features}),
        )
        .map_err(|e| e.to_string())?;
        if data.len() > 128 * 1024 * 1024 {
            return Err("Project exceeds 128 MB".into());
        }
        let temp = path.with_file_name(format!(".sidescan-{}-{id}.tmp", std::process::id()));
        use std::io::Write;
        let mut f = fs::File::create_new(&temp).map_err(|e| e.to_string())?;
        let result = f.write_all(&data).and_then(|_| f.sync_all());
        drop(f);
        result.and_then(|_| fs::rename(&temp, &path)).map_err(|e| {
            let _ = fs::remove_file(&temp);
            e.to_string()
        })?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}
