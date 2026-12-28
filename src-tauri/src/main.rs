#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod engine;
mod project;
use engine::{Grid, Log, Scan, Session, Settings};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, DragDropEvent, Manager, WindowEvent,
};
#[derive(Default)]
struct Store {
    pending: Mutex<HashMap<u64, (PathBuf, bool)>>,
    source: Mutex<HashMap<u64, PathBuf>>,
    next: Mutex<Vec<PathBuf>>,
    tickets: AtomicU64,
    active: Mutex<HashMap<u64, Arc<Session>>>,
    loading: AtomicU64,
    adjusting: Mutex<HashMap<u64, u64>>,
}
impl Store {
    fn get(&self, id: u64) -> Result<Arc<Session>, String> {
        self.active
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or("Closed".into())
    }
}
fn js(app: &AppHandle, code: &str) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(code);
    }
}
fn offer(app: &AppHandle, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    app.state::<Store>().next.lock().unwrap().extend(paths);
    js(app, "window.receiveLog?.()");
}
#[tauri::command]
async fn pick_log(app: AppHandle, kind: String) -> Result<(), String> {
    let paths = tauri::async_runtime::spawn_blocking(move || {
        let dlg = rfd::FileDialog::new();
        match kind.as_str() {
            "folder" => dlg.pick_folder().map(|p| vec![p]),
            "gpx" => dlg.add_filter("GPX", &["gpx"]).pick_files(),
            _ => dlg
                .add_filter("Recordings, GPX or project", &["sl2", "gpx", "geojson"])
                .pick_files(),
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(paths) = paths {
        offer(&app, paths)
    }
    Ok(())
}
#[tauri::command]
fn release_log(state: tauri::State<Store>, id: u64) {
    cancel_read(state.clone(), id);
    state.active.lock().unwrap().remove(&id);
    state.source.lock().unwrap().remove(&id);
    state.adjusting.lock().unwrap().remove(&id);
}
#[tauri::command]
fn cancel_read(state: tauri::State<Store>, id: u64) {
    let _ = state
        .loading
        .compare_exchange(id, 0, Ordering::SeqCst, Ordering::Relaxed);
}
#[tauri::command]
async fn read_log(app: AppHandle, id: u64, ticket: u64, o: Settings) -> Result<Response, String> {
    let store = app.state::<Store>();
    let (path, project) = store
        .pending
        .lock()
        .unwrap()
        .remove(&ticket)
        .ok_or("No pending file")?;
    store.loading.store(id, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        let start = std::time::Instant::now();
        let log = Log::open(
            &path,
            |i, n| {
                if store.loading.load(Ordering::Relaxed) != id {
                    return false;
                }
                js(&app, &format!("window.readProgress?.({id},{i}/{n})"));
                true
            },
            |prefix| {
                if project {
                    return;
                }
                let initial = Arc::new(Session::prepare(Arc::new(prefix), &o));
                if store.loading.load(Ordering::SeqCst) == id {
                    store.active.lock().unwrap().insert(id, initial);
                    js(&app, &format!("window.sonarPreview?.({id})"));
                }
            },
        )?;
        let s = Arc::new(Session::prepare(Arc::new(log), &o));
        let bytes = s.columns(true);
        if store
            .loading
            .compare_exchange(id, 0, Ordering::SeqCst, Ordering::Relaxed)
            .is_err()
        {
            return Err("Closed".into());
        }
        store.source.lock().unwrap().insert(id, path);
        store.active.lock().unwrap().insert(id, s);
        eprintln!("SL2 read + processing + UI packet {:?}", start.elapsed());
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn preview_log(app: AppHandle, id: u64) -> Result<Response, String> {
    let s = app.state::<Store>().get(id)?;
    Ok(Response::new(s.columns(true)))
}
#[tauri::command]
async fn recompute(
    app: AppHandle,
    id: u64,
    revision: u64,
    o: Settings,
) -> Result<Response, String> {
    let store = app.state::<Store>();
    let old = store.get(id)?;
    store.adjusting.lock().unwrap().insert(id, revision);
    tauri::async_runtime::spawn_blocking(move || {
        let s = Arc::new(Session::prepare(old.log.clone(), &o));
        let bytes = s.columns(false);
        let store = app.state::<Store>();
        let mut active = store.active.lock().unwrap();
        if store.adjusting.lock().unwrap().get(&id) == Some(&revision) && active.contains_key(&id) {
            active.insert(id, s);
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn waterfall(app: AppHandle, id: u64, o: Settings, g: Scan) -> Result<Response, String> {
    let s = app.state::<Store>().get(id)?;
    tauri::async_runtime::spawn_blocking(move || s.scan(&o, &g).map(Response::new))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn raster(app: AppHandle, id: u64, o: Settings, g: Grid) -> Result<Response, String> {
    let s = app.state::<Store>().get(id)?;
    tauri::async_runtime::spawn_blocking(move || s.mosaic(&o, &g).map(Response::new))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_file(request: Request<'_>) -> Result<bool, String> {
    let name = request
        .headers()
        .get("x-filename")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("export")
        .to_owned();
    if name.contains(['/', '\\'])
        || ![".png", ".gpx", ".geojson", ".json", ".tif", ".csv"]
            .iter()
            .any(|ext| name.ends_with(ext))
    {
        return Err("Unexpected export format".into());
    }
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected a binary file.".into());
    };
    let out = data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let file = rfd::FileDialog::new().set_file_name(name).save_file();
        if let Some(path) = file {
            if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("sl2"))
            {
                return Err("Choose an export filename, not a recording.".into());
            }
            std::fs::write(path, out).map_err(|e| e.to_string())?;
            Ok(true)
        } else {
            Ok(false)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    let store = Store::default();
    *store.next.lock().unwrap() = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| project::supported(p) || p.is_dir())
        .collect();
    tauri::Builder::default()
        .manage(store)
        .invoke_handler(tauri::generate_handler![
            project::pending_log,
            project::save_project,
            pick_log,
            cancel_read,
            release_log,
            read_log,
            preview_log,
            recompute,
            waterfall,
            raster,
            save_file
        ])
        .on_window_event(|window, e| {
            if let WindowEvent::DragDrop(evt) = e {
                let app = window.app_handle();
                match evt {
                    DragDropEvent::Drop { paths, .. } => {
                        js(app, "window.dragHint?.(false)");
                        offer(app, paths.clone())
                    }
                    DragDropEvent::Enter { .. } => js(app, "window.dragHint?.(true)"),
                    DragDropEvent::Leave => js(app, "window.dragHint?.(false)"),
                    _ => (),
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Failed to start SL2 Viewer")
        .run(|app, e| {
            let _ = (&app, &e);
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = e {
                offer(
                    app,
                    urls.iter().filter_map(|u| u.to_file_path().ok()).collect(),
                )
            }
        });
}
