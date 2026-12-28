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
pub fn recording(p: &Path) -> bool {
    extension(p, "sl2") || extension(p, "sl3")
}
pub fn supported(p: &Path) -> bool {
    recording(p) || extension(p, "geojson") || extension(p, "gpx")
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
fn locate(dir: &Path, item: &Value) -> Result<PathBuf, String> {
    let src = PathBuf::from(item["source"].as_str().ok_or("Missing source")?);
    let filename = src.file_name().ok_or("Missing log filename")?;
    let matches = |p: &Path| {
        recording(p) && p.is_file() && fingerprint(p).is_ok_and(|v| item["identity"] == v)
    };
    let mut candidates = vec![dir.join(filename)];
    if !src.is_absolute()
        && !src.components().any(|c| {
            matches!(
                c,
                std::path::Component::Prefix(_) | std::path::Component::RootDir
            )
        })
    {
        candidates.push(dir.join(&src))
    }
    let file = if let Some(p) = candidates.into_iter().find(|p| matches(p)) {
        p
    } else {
        let chosen = rfd::FileDialog::new()
            .set_title(format!("Locate {}", filename.to_string_lossy()))
            .add_filter("Original recording", &["sl2", "sl3"])
            .pick_file()
            .ok_or("Project needs its original recording")?;
        if !matches(&chosen) {
            return Err("Recording does not match this project".into());
        }
        chosen
    };
    file.canonicalize().map_err(|e| e.to_string())
}
fn resolve(path: &Path) -> Result<(Vec<PathBuf>, Value), String> {
    if !extension(path, "geojson") || !path.is_file() {
        return Err("Choose a sidescan project".into());
    }
    if path.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 * 1024 {
        return Err("Project exceeds 128 MB".into());
    }
    let mut doc: Value = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let mut project = doc
        .get_mut("sidescan")
        .ok_or("Missing project settings")?
        .take();
    if doc["type"] != "FeatureCollection" || !doc["features"].is_array() {
        return Err("Choose a sidescan project GeoJSON".into());
    }
    let dir = path.parent().unwrap();
    let files = match project["version"].as_u64() {
        Some(1) => vec![locate(dir, &project)?],
        Some(2) => project["tracks"]
            .as_array()
            .ok_or("Missing project tracks")?
            .iter()
            .map(|t| locate(dir, t))
            .collect::<Result<Vec<_>, _>>()?,
        _ => return Err("Unsupported project version".into()),
    };
    project["contacts"] = Value::Array(
        doc["features"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .filter(|v| v["geometry"]["type"] == "Point" || v["properties"]["kind"] == "gpx")
            .map(Value::take)
            .collect(),
    );
    Ok((files, project))
}
fn expand(path: PathBuf, out: &mut Vec<PathBuf>) -> Result<(), String> {
    if path.is_dir() {
        for item in fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = item.map_err(|e| e.to_string())?;
            if entry.file_name().to_string_lossy().starts_with('.')
                || entry.file_type().map_err(|e| e.to_string())?.is_symlink()
            {
                continue;
            }
            expand(entry.path(), out)?
        }
    } else if recording(&path) || extension(&path, "gpx") {
        out.push(path)
    }
    Ok(())
}
#[tauri::command]
pub async fn pending_log(app: AppHandle) -> Result<Option<Value>, String> {
    use std::sync::atomic::Ordering;
    let inputs = std::mem::take(&mut *app.state::<Store>().next.lock().unwrap());
    if inputs.is_empty() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move||{
        let store=app.state::<Store>();
        let mut project=Value::Null;
        let mut files=Vec::new();
        if inputs.len()==1 && extension(&inputs[0],"geojson"){
            (files,project)=resolve(&inputs[0])?;
        }else{
            if inputs.iter().any(|p|extension(p,"geojson")){return Err("Open one project at a time".into())}
            for input in inputs{expand(input,&mut files)?}
            files.sort();files.dedup();
            if files.is_empty(){return Err("No SL2, SL3 or GPX files found".into())}
        }
        let mut batch=Vec::new();
        let mut pending=std::collections::HashMap::new();
        for path in files{
            let meta=path.metadata().map_err(|e|e.to_string())?;
            if !meta.is_file(){continue}
            let name=path.file_name().unwrap().to_string_lossy().to_string();
            if extension(&path,"gpx"){
                if meta.len()>64*1024*1024{return Err(format!("{name} exceeds 64 MB"))}
                let xml=fs::read_to_string(&path).map_err(|e|e.to_string())?;
                batch.push(json!({"name":name,"xml":xml}));
            }else{
                let ticket=store.tickets.fetch_add(1,Ordering::Relaxed)+1;
                use std::hash::{Hash, Hasher};
                let mut hasher=std::collections::hash_map::DefaultHasher::new();
                path.hash(&mut hasher);
                batch.push(json!({"name":name,"sourceId":hasher.finish().to_string(),"size":meta.len(),"streaming":crate::engine::is_cloud(&meta),"ticket":ticket}));
                pending.insert(ticket,(path,!project.is_null()));
            }
        }
        *store.pending.lock().unwrap()=pending;
        Ok(Some(json!({"files":batch,"project":project})))
    }).await.map_err(|e|e.to_string())?
}
#[derive(serde::Deserialize)]
pub struct SaveTrack {
    id: u64,
    limits: [usize; 2],
    o: Settings,
}
#[tauri::command]
pub async fn save_project(
    app: AppHandle,
    mut view: Value,
    contacts: Vec<Value>,
    tracks: Vec<SaveTrack>,
) -> Result<bool, String> {
    let store = app.state::<Store>();
    let mut sources = Vec::new();
    for t in tracks {
        let session = store.get(t.id)?;
        let source = store
            .source
            .lock()
            .unwrap()
            .get(&t.id)
            .cloned()
            .ok_or("Wait for all recordings to load")?;
        sources.push((source, session, t))
    }
    tauri::async_runtime::spawn_blocking(move || {
        let default = if sources.len() == 1 {
            format!(
                "{}.geojson",
                sources[0].0.file_stem().unwrap().to_string_lossy()
            )
        } else {
            "Survey.geojson".into()
        };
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
        let mut features = Vec::new();
        let items = view["tracks"].as_array_mut().ok_or("Missing track list")?;
        if items.len() != sources.len() {
            return Err("Track list mismatch".into());
        }
        for (item, (source, session, t)) in items.iter_mut().zip(sources) {
            item["source"] = json!(relative(path.parent().unwrap(), &source)
                .to_string_lossy()
                .replace('\\', "/"));
            item["identity"] = json!(fingerprint(&source)?);
            for mut f in session.footprints(&t.o, t.limits) {
                f["properties"]["file"] = json!(source.file_name().unwrap().to_string_lossy());
                f["properties"]["track"] = item["key"].clone();
                features.push(f);
            }
        }
        let id = std::process::id();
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Log, Session};
    use std::sync::Arc;

    // Straight 8 m line. Each side has a 10 m slant range at 6 m depth.
    fn recording() -> Vec<u8> {
        let mut data = vec![2, 0, 0, 0, 0, 0, 0, 0];
        for i in 0..=40u32 {
            let pos = data.len() as u32;
            let mut row = vec![40; 144 + 400];
            row[..144].fill(0);
            row[0..4].copy_from_slice(&pos.to_le_bytes());
            row[28..30].copy_from_slice(&544u16.to_le_bytes());
            row[32..34].copy_from_slice(&5u16.to_le_bytes());
            row[34..36].copy_from_slice(&400u16.to_le_bytes());
            row[36..40].copy_from_slice(&i.to_le_bytes());
            for (off, metres) in [(40, -10f32), (44, 10.), (64, 6.)] {
                row[off..off + 4].copy_from_slice(&(metres / 0.3048).to_le_bytes());
            }
            row[108..112].copy_from_slice(&100000u32.to_le_bytes());
            row[112..116].copy_from_slice(&(100000 + i / 5).to_le_bytes());
            row[140..144].copy_from_slice(&(100 * i).to_le_bytes());
            data.extend(row)
        }
        data
    }

    #[test]
    fn portable_project_and_coverage() {
        let root = std::env::temp_dir().join(format!("sl2-geojson-test-{}", std::process::id()));
        fs::create_dir_all(root.join("work")).unwrap();
        let source = root.join("source.sl2");
        let path = root.join("work/survey.geojson");
        fs::write(&source, recording()).unwrap();
        let o: Settings = serde_json::from_value(json!({
          "auto":80,"gain":0,"contrast":100,"denoise":1,"heading":0,"offset":0,
          "layback":0,"smooth":1,"mask":1.5,"outer":100,"minSpeed":0.7,"maxTurn":10,
          "side":"both","method":"blend","bottom":"log","picks":[],"exclude":[[17,23]]
        }))
        .unwrap();
        let log = Log::open(&source, |_, _| true, |_| {}).unwrap();
        let session = Session::prepare(Arc::new(log), &o);
        let mut features = session.footprints(&o, [0, 40]);
        assert_eq!(features[0]["geometry"]["type"], "LineString");
        let coverage = &features[1]["geometry"];
        assert_eq!(coverage["type"], "MultiPolygon");
        let polys = coverage["coordinates"].as_array().unwrap();
        assert_eq!(polys.len(), 4, "two sides split by the masked interval");
        for poly in polys {
            let ring = poly[0].as_array().unwrap();
            assert!(ring.len() >= 4);
            assert_eq!(ring.first(), ring.last())
        }
        let filtered = session.footprints(&o, [17, 23]);
        assert!(filtered[1]["geometry"].is_null());
        let contact = json!({"type":"Feature","properties":{"ping":7,"name":"Test"},
          "geometry":{"type":"Point","coordinates":[1.0,2.0]}});
        features.push(contact.clone());
        let project = json!({"type":"FeatureCollection","features":features,
          "sidescan":{"version":1,"identity":fingerprint(&source).unwrap(),
          "source":relative(path.parent().unwrap(),&source),"zoom":2}});
        fs::write(&path, serde_json::to_vec(&project).unwrap()).unwrap();
        let (file, view) = resolve(&path).unwrap();
        assert_eq!(file, vec![source.canonicalize().unwrap()]);
        assert_eq!(view["zoom"], 2);
        assert_eq!(view["contacts"], json!([contact]));
        let second = root.join("work/other.SL3");
        let mut data = recording();
        data.extend([0; 8]);
        fs::write(&second, data).unwrap();
        let mut survey = project.clone();
        survey["sidescan"] = json!({"version":2,"tracks":[
            {"key":"a","source":"other.SL3","identity":fingerprint(&second).unwrap(),"visible":false},
            {"key":"b","source":project["sidescan"]["source"],"identity":project["sidescan"]["identity"]}
        ]});
        fs::write(&path, serde_json::to_vec(&survey).unwrap()).unwrap();
        let (mut files, view) = resolve(&path).unwrap();
        assert_eq!(files[0], second.canonicalize().unwrap());
        assert_eq!(view["tracks"][0]["visible"], false);
        let mut found = vec![];
        expand(root.canonicalize().unwrap(), &mut found).unwrap();
        files.sort();
        found.sort();
        assert_eq!(files, found);
        fs::remove_file(second).unwrap();
        drop(session);
        fs::remove_file(&source).unwrap();
        fs::remove_file(&path).unwrap();
        fs::remove_dir(root.join("work")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
