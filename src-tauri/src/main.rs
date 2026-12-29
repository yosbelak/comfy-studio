//! Comfy Studio desktop: the studio's web build in a native window, talking to any ComfyUI server.
//!
//! A local relay on 127.0.0.1:PORT serves the bundled page and forwards every other request (and the
//! /ws socket) to the chosen ComfyUI. Page and API share one origin, so ComfyUI's origin check
//! ("Sec-Fetch-Site: cross-site" and Origin != Host are 403) and CORS never come into play. The relay makes
//! that check itself (see `allowed`), because it hides the origin of what it forwards.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod launch;

use std::{
    path::{Path, PathBuf},
    process::Child,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::Body,
    extract::{
        ws::{Message as PageMsg, WebSocketUpgrade},
        Query, Request, State,
    },
    http::{header, StatusCode, Uri},
    middleware::{from_fn, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::RwLock;
use tokio_tungstenite::tungstenite::Message as ComfyMsg;

/// Fixed, so the page keeps one origin (and with it its saved history and settings) across launches.
const PORT: u16 = 51888;
const DEFAULT_SERVER: &str = "http://127.0.0.1:8188";

#[derive(Clone)]
struct Relay {
    server: Arc<RwLock<String>>,
    config: PathBuf,
    http: reqwest::Client,
    handle: AppHandle,
    /// ComfyUI folder + flags, saved in launch.json next to server.txt
    launch_cfg: PathBuf,
    log: PathBuf,
    /// the ComfyUI this app started (None when the user runs ComfyUI themselves)
    ours: Arc<Mutex<Option<Ours>>>,
    /// the built-in engine (a private ComfyUI set up by the app) and its setup progress
    engine_dir: PathBuf,
    setup: Arc<Mutex<Setup>>,
}

struct Ours {
    child: Child,
    runs: Runs,
}

/// What a ComfyUI was started for: its folder, plus the models folder of the built-in engine.
#[derive(Clone, PartialEq)]
struct Runs {
    folder: PathBuf,
    models: PathBuf,
}

/// True when our ComfyUI already runs for `wanted`; one that runs for something else is stopped.
fn keep(ours: &mut Option<Ours>, wanted: &Runs) -> bool {
    let Some(o) = ours else { return false };
    // one that exited stays, so the studio can show its exit code and log
    if o.child.try_wait().ok().flatten().is_some() {
        return false;
    }
    if o.runs != *wanted {
        launch::stop(&mut o.child);
        *ours = None;
        return false;
    }
    true
}

#[derive(Serialize, Default)]
struct Setup {
    running: bool,
    step: String,
    error: Option<String>,
}

/// engine = run the built-in engine on `models`; otherwise `folder` (empty = start nothing).
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
struct LaunchSettings {
    engine: bool,
    models: String,
    folder: String,
    args: String,
}

impl LaunchSettings {
    fn cleaned(self) -> Self {
        let clean = |s: String| s.trim().trim_matches('"').to_string();
        Self { engine: self.engine, models: clean(self.models), folder: clean(self.folder), args: self.args.trim().to_string() }
    }
}

fn setup_log(relay: &Relay) -> PathBuf {
    relay.engine_dir.join("setup.log")
}

fn read_launch(path: &Path) -> LaunchSettings {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Only a ComfyUI on this PC can be started from a folder.
fn local_port(server: &str) -> Option<u16> {
    let url = reqwest::Url::parse(server).ok()?;
    matches!(url.host_str()?, "127.0.0.1" | "localhost" | "[::1]").then(|| url.port_or_known_default()).flatten()
}

async fn reachable(relay: &Relay, server: &str) -> bool {
    relay.http.get(format!("{server}/system_stats")).timeout(Duration::from_millis(1500)).send().await.is_ok_and(|r| r.status().is_success())
}

/// Starts ComfyUI from the saved folder unless one is already answering (EZi, a .bat) or ours is still running.
/// Ours is replaced when another folder was picked, or other models for the engine; new flags wait for the next start.
async fn start_comfy(relay: &Relay) -> Result<(), String> {
    let settings = read_launch(&relay.launch_cfg);
    let (runs, args) = if settings.engine {
        if !engine::installed(&relay.engine_dir) {
            return Ok(()); // the studio shows the setup screen
        }
        engine::add_nodes(&relay.engine_dir)?;
        (Runs { folder: relay.engine_dir.clone(), models: PathBuf::from(&settings.models) }, format!("{} {}", settings.args, engine::args(&relay.engine_dir, &settings.models)))
    } else if settings.folder.is_empty() {
        return Ok(());
    } else {
        (Runs { folder: PathBuf::from(&settings.folder), models: PathBuf::new() }, settings.args.clone())
    };
    let server = relay.server.read().await.clone();
    let Some(port) = local_port(&server) else { return Err(format!("{server} is another computer, so it can't be started from here")) };
    // before asking the address: our old one would answer there too
    if keep(&mut relay.ours.lock().unwrap(), &runs) || reachable(relay, &server).await {
        return Ok(());
    }
    let install = launch::find_install(&runs.folder)?;
    let mut ours = relay.ours.lock().unwrap();
    // another request may have started it meanwhile
    if keep(&mut ours, &runs) {
        return Ok(());
    }
    *ours = Some(Ours { child: launch::start(&install, &args, port, &relay.log)?, runs });
    Ok(())
}

/// Points the relay (and server.txt) at another ComfyUI address.
async fn save_server(relay: &Relay, url: &str) -> Result<(), String> {
    std::fs::write(&relay.config, url).map_err(|e| format!("Could not save the address: {e}"))?;
    *relay.server.write().await = url.to_string();
    Ok(())
}

fn check_models(models: &str) -> Result<(), String> {
    let dir = Path::new(models);
    if models.is_empty() {
        return Err("Pick a models folder".into());
    }
    if !dir.exists() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {models}: {e}"))?;
    }
    if !dir.is_dir() {
        return Err(format!("{models} is not a folder"));
    }
    // an empty folder gets the Krea 2 starter set; otherwise it must be a ComfyUI models folder
    // (these subfolders catch picking the install folder by mistake)
    if !engine::needs_models(dir) && !["checkpoints", "diffusion_models", "unet", "loras", "vae"].iter().any(|d| dir.join(d).is_dir()) {
        return Err(format!("{models} doesn't look like a ComfyUI models folder (no checkpoints, diffusion_models, loras or vae inside). Pick your models folder, or an empty folder to download the Krea 2 models into."));
    }
    Ok(())
}

/// Background setup: the engine itself if it isn't set up yet, then the Krea 2 starter models if
/// the models folder is empty, then starts it. The studio follows along through relay.setup.
async fn spawn_setup(relay: &Relay, settings: LaunchSettings) -> Result<(), String> {
    {
        let mut setup = relay.setup.lock().unwrap();
        if setup.running {
            return Err("The engine is already being set up".into());
        }
        *setup = Setup { running: true, step: "Starting".into(), error: None };
    }
    let _ = std::fs::write(&relay.launch_cfg, serde_json::to_string_pretty(&settings).unwrap_or_default());
    let _ = save_server(relay, engine::URL).await;
    let task = relay.clone();
    tauri::async_runtime::spawn(async move {
        let (dir, log, progress, models) = (task.engine_dir.clone(), setup_log(&task), task.setup.clone(), PathBuf::from(&settings.models));
        let result = tokio::task::spawn_blocking(move || {
            let step = |s: &str| progress.lock().unwrap().step = s.to_string();
            if !engine::installed(&dir) {
                engine::install(&dir, &log, step)?;
            }
            if engine::needs_models(&models) {
                engine::download_models(&models, &log, step)?;
            }
            Ok::<(), String>(())
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let result = match result {
            Ok(()) => start_comfy(&task).await,
            Err(e) => Err(e),
        };
        let mut setup = task.setup.lock().unwrap();
        setup.running = false;
        setup.error = result.err();
    });
    Ok(())
}

/// First-run setup of the built-in engine (plus the starter models for an empty folder), then start it.
async fn install_engine(State(relay): State<Relay>, Json(body): Json<LaunchSettings>) -> Response {
    let body = body.cleaned();
    if let Err(e) = check_models(&body.models) {
        return (StatusCode::BAD_REQUEST, e).into_response();
    }
    let settings = LaunchSettings { engine: true, models: body.models, folder: String::new(), args: body.args };
    match spawn_setup(&relay, settings).await {
        Ok(()) => StatusCode::ACCEPTED.into_response(),
        Err(e) => (StatusCode::CONFLICT, e).into_response(),
    }
}

async fn open_output(State(relay): State<Relay>) -> StatusCode {
    let dir = engine::output_dir(&relay.engine_dir);
    let _ = std::fs::create_dir_all(&dir);
    match std::process::Command::new("explorer.exe").arg(&dir).spawn() {
        Ok(_) => StatusCode::NO_CONTENT,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn comfy_status(State(relay): State<Relay>) -> Json<serde_json::Value> {
    let settings = read_launch(&relay.launch_cfg);
    let server = relay.server.read().await.clone();
    let up = reachable(&relay, &server).await;
    let ours = relay.ours.lock().unwrap().as_mut().map(|o| o.child.try_wait().ok().flatten());
    // ours: None = not started by the app, Some(None) = still running, Some(Some(code)) = exited
    let (status, log) = match ours {
        Some(None) if up => ("running", None),
        Some(None) => ("starting", Some(launch::log_tail(&relay.log, 4))),
        _ if up => ("external", None),
        Some(Some(code)) => ("exited", Some(format!("Exit code {}\n{}", code.code().unwrap_or(-1), launch::log_tail(&relay.log, 25)))),
        None => ("off", None),
    };
    let setup = relay.setup.lock().unwrap();
    let setup_tail = (setup.running || setup.error.is_some()).then(|| launch::log_tail(&setup_log(&relay), 6));
    Json(json!({
        "engine": settings.engine, "models": settings.models, "folder": settings.folder, "args": settings.args,
        "status": status, "local": local_port(&server).is_some(), "log": log, "logPath": relay.log,
        "engineInstalled": engine::installed(&relay.engine_dir), "engineDir": relay.engine_dir, "comfyVersion": engine::COMFY_TAG,
        "setup": *setup, "setupLog": setup_tail,
    }))
}

/// Saves the launch settings, then starts ComfyUI if it isn't running. Choosing the engine also
/// points the studio at it; choosing a folder (or nothing) leaves the address as it is.
async fn set_comfy(State(relay): State<Relay>, Json(settings): Json<LaunchSettings>) -> Response {
    let settings = settings.cleaned();
    let check = if settings.engine {
        check_models(&settings.models).and_then(|_| if engine::installed(&relay.engine_dir) { Ok(()) } else { Err("The built-in engine isn't set up yet".into()) })
    } else if !settings.folder.is_empty() {
        launch::find_install(Path::new(&settings.folder)).map(|_| ())
    } else {
        Ok(())
    };
    if let Err(e) = check {
        return (StatusCode::BAD_REQUEST, e).into_response();
    }
    // an empty models folder for an engine that's already set up: download the starter set first
    if settings.engine && engine::needs_models(Path::new(&settings.models)) {
        return match spawn_setup(&relay, settings).await {
            Ok(()) => StatusCode::ACCEPTED.into_response(),
            Err(e) => (StatusCode::CONFLICT, e).into_response(),
        };
    }
    if let Err(e) = std::fs::write(&relay.launch_cfg, serde_json::to_string_pretty(&settings).unwrap_or_default()) {
        return (StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save the folder: {e}")).into_response();
    }
    if settings.engine {
        if let Err(e) = save_server(&relay, engine::URL).await {
            return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response();
        }
    }
    match start_comfy(&relay).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

#[derive(Deserialize)]
struct FolderQuery {
    folder: String,
}

/// What the picker shows for a folder: whether it's a ComfyUI install, and the flags of its .bat launchers.
async fn detect_comfy(Query(q): Query<FolderQuery>) -> Response {
    let folder = PathBuf::from(q.folder.trim().trim_matches('"'));
    match launch::find_install(&folder) {
        Ok(install) => {
            let launchers: Vec<_> = launch::launchers(&folder, &install).into_iter().map(|(name, args)| json!({ "name": name, "args": args })).collect();
            Json(json!({ "python": install.python, "launchers": launchers })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

#[derive(Deserialize)]
struct BrowseQuery {
    title: Option<String>,
}

/// Windows folder dialog; 204 when cancelled.
async fn browse(State(relay): State<Relay>, Query(q): Query<BrowseQuery>) -> Response {
    let handle = relay.handle.clone();
    let title = q.title.unwrap_or_else(|| "Pick a folder".into());
    let picked = tokio::task::spawn_blocking(move || handle.dialog().file().set_title(title).blocking_pick_folder()).await.ok().flatten();
    match picked.and_then(|p| p.into_path().ok()) {
        Some(path) => path.display().to_string().into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

/// Request headers worth forwarding. Origin, Referer and Sec-Fetch-* are dropped on purpose.
const FORWARD_REQUEST: [header::HeaderName; 3] = [header::CONTENT_TYPE, header::ACCEPT, header::RANGE];
const FORWARD_RESPONSE: [header::HeaderName; 5] =
    [header::CONTENT_TYPE, header::CONTENT_DISPOSITION, header::CACHE_CONTROL, header::CONTENT_RANGE, header::ACCEPT_RANGES];

/// The page's own files have an extension (index.html, assets/*.js, icons); ComfyUI's API paths
/// (/prompt, /view, /object_info/X, /upload/image) never do. The extension check matters because
/// Tauri's asset lookup answers every unknown path with index.html.
fn is_page_file(path: &str) -> bool {
    path == "/" || path.rsplit('/').next().is_some_and(|name| name.contains('.'))
}

/// The relay can start programs and passes requests on without their Origin, so ComfyUI can't refuse other
/// websites itself. Browsers name the site behind a request in Origin and Sec-Fetch-Site; a website that points
/// its own name at this PC shows it in Host. Programs without a browser send neither and could do all this anyway.
fn allowed(host: Option<&str>, origin: Option<&str>, site: Option<&str>) -> bool {
    host == Some(format!("127.0.0.1:{PORT}").as_str())
        && origin.is_none_or(|o| o == format!("http://127.0.0.1:{PORT}"))
        && site.is_none_or(|s| matches!(s, "same-origin" | "none"))
}

async fn guard(req: Request, next: Next) -> Response {
    let ok = {
        // a value that isn't plain text counts as another site
        let get = |name: &str| req.headers().get(name).map(|v| v.to_str().unwrap_or("?"));
        allowed(get("host"), get("origin"), get("sec-fetch-site"))
    };
    if !ok {
        return (StatusCode::FORBIDDEN, "Only Comfy Studio's own page can use this address").into_response();
    }
    next.run(req).await
}

fn guarded(router: Router) -> Router {
    router.layer(from_fn(guard))
}

/// Bundled page files first (GET only), everything else goes to ComfyUI.
async fn fallback(State(relay): State<Relay>, req: Request) -> Response {
    let path = req.uri().path();
    if req.method() == axum::http::Method::GET && is_page_file(path) {
        let path = if path == "/" { "/index.html" } else { path };
        if let Some(asset) = relay.handle.asset_resolver().get(path.to_string()) {
            // Tauri guesses text/html for .webmanifest
            let mime = if path.ends_with(".webmanifest") { "application/manifest+json".to_string() } else { asset.mime_type().to_string() };
            return ([(header::CONTENT_TYPE, mime)], asset.bytes().to_vec()).into_response();
        }
    }
    let server = relay.server.read().await.clone();
    let url = format!("{server}{}", req.uri().path_and_query().map_or("/", |p| p.as_str()));
    forward(&relay, &url, req, &format!("ComfyUI at {server} is not reachable")).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_files_vs_api_paths() {
        for p in ["/", "/index.html", "/assets/index-abc.js", "/icon-512.png", "/manifest.webmanifest"] {
            assert!(is_page_file(p), "{p}");
        }
        for p in ["/prompt", "/view", "/system_stats", "/object_info/CLIPLoader", "/upload/image"] {
            assert!(!is_page_file(p), "{p}");
        }
    }

    #[test]
    fn only_the_apps_own_page_gets_through() {
        tauri::async_runtime::block_on(async {
            let app = guarded(Router::new().route("/__desktop/server", get(|| async { "x" }).post(|| async { "x" })).fallback(|| async { "x" }));
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            tauri::async_runtime::spawn(async move { axum::serve(listener, app).await });
            let own = "127.0.0.1:51888";
            let cases: [(&str, &str, &[(&str, &str)], u16); 8] = [
                ("the window opening the page", own, &[("sec-fetch-site", "none")], 200),
                ("the page's own requests", own, &[("sec-fetch-site", "same-origin"), ("origin", "http://127.0.0.1:51888")], 200),
                ("a tool without a browser", own, &[], 200),
                ("another website", own, &[("sec-fetch-site", "cross-site"), ("origin", "https://example.com")], 403),
                ("another website, older browser", own, &[("origin", "https://example.com")], 403),
                ("a sandboxed frame", own, &[("origin", "null")], 403),
                ("another program's page on this PC", own, &[("sec-fetch-site", "same-site"), ("origin", "http://127.0.0.1:8188")], 403),
                ("a website whose name points at this PC", "evil.example:51888", &[("sec-fetch-site", "same-origin"), ("origin", "http://evil.example:51888")], 403),
            ];
            for path in ["/__desktop/server", "/prompt"] {
                for (who, host, headers, status) in cases {
                    let mut req = reqwest::Client::new().post(format!("{base}{path}")).header("host", host);
                    for (name, value) in headers {
                        req = req.header(*name, *value);
                    }
                    assert_eq!(req.send().await.unwrap().status().as_u16(), status, "{who}: {path}");
                }
            }
        });
    }

    #[test]
    fn another_choice_replaces_our_comfyui() {
        let runs = |folder: &str, models: &str| Runs { folder: folder.into(), models: models.into() };
        let start = |cmd: &str, runs: Runs| {
            let child = std::process::Command::new("cmd.exe").args(["/c", cmd]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap();
            Some(Ours { child, runs })
        };
        let mut ours = start("ping -n 60 127.0.0.1", runs("engine", "models"));
        assert!(keep(&mut ours, &runs("engine", "models")), "the same choice keeps it running");
        assert!(!keep(&mut ours, &runs("engine", "other models")) && ours.is_none(), "other models: stopped");

        ours = start("ping -n 60 127.0.0.1", runs("folder", ""));
        assert!(!keep(&mut ours, &runs("engine", "models")) && ours.is_none(), "folder to engine: stopped");

        ours = start("exit 3", runs("folder", ""));
        ours.as_mut().unwrap().child.wait().unwrap();
        assert!(!keep(&mut ours, &runs("folder", "")), "one that exited must be started again");
        assert!(!keep(&mut None, &runs("folder", "")));
    }
}

async fn forward(relay: &Relay, url: &str, req: Request, unreachable: &str) -> Response {
    let mut builder = relay.http.request(req.method().clone(), url);
    for name in FORWARD_REQUEST {
        if let Some(v) = req.headers().get(&name) {
            builder = builder.header(name, v.clone());
        }
    }
    let body = match axum::body::to_bytes(req.into_body(), usize::MAX).await {
        Ok(b) => b,
        Err(e) => return (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    };
    match builder.body(body).send().await {
        Ok(res) => {
            let mut out = Response::builder().status(res.status());
            for name in FORWARD_RESPONSE {
                if let Some(v) = res.headers().get(&name) {
                    out = out.header(name, v.clone());
                }
            }
            // streamed, so big /view images are not buffered twice
            out.body(Body::from_stream(res.bytes_stream())).unwrap_or_else(|e| (StatusCode::BAD_GATEWAY, e.to_string()).into_response())
        }
        Err(e) => (StatusCode::BAD_GATEWAY, format!("{unreachable}: {e}")).into_response(),
    }
}

/// ComfyUI's progress socket, including binary preview frames, piped both ways.
async fn ws_route(State(relay): State<Relay>, uri: Uri, ws: WebSocketUpgrade) -> Response {
    let server = relay.server.read().await.clone();
    let target = format!("{}{}", server.replacen("http", "ws", 1), uri.path_and_query().map_or("/ws", |p| p.as_str()));
    // reach ComfyUI before accepting the page's socket, so an unreachable server reads as offline
    // in the studio instead of a socket that opens and drops at once
    let comfy = match tokio_tungstenite::connect_async(target).await {
        Ok((comfy, _)) => comfy,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("ComfyUI at {server} is not reachable: {e}")).into_response(),
    };
    ws.on_upgrade(move |page| async move {
        let (mut comfy_tx, mut comfy_rx) = comfy.split();
        let (mut page_tx, mut page_rx) = page.split();
        let down = async {
            while let Some(Ok(m)) = comfy_rx.next().await {
                let m = match m {
                    ComfyMsg::Text(t) => PageMsg::Text(t.to_string().into()),
                    ComfyMsg::Binary(b) => PageMsg::Binary(b),
                    ComfyMsg::Close(_) => break,
                    _ => continue,
                };
                if page_tx.send(m).await.is_err() {
                    break;
                }
            }
        };
        let up = async {
            while let Some(Ok(m)) = page_rx.next().await {
                let m = match m {
                    PageMsg::Text(t) => ComfyMsg::Text(t.to_string().into()),
                    PageMsg::Binary(b) => ComfyMsg::Binary(b),
                    PageMsg::Close(_) => break,
                    _ => continue,
                };
                if comfy_tx.send(m).await.is_err() {
                    break;
                }
            }
        };
        tokio::select! { _ = down => {}, _ = up => {} }
    })
}

/// The studio's server picker reads and sets the ComfyUI address here (saved in the app config dir).
async fn get_server(State(relay): State<Relay>) -> String {
    relay.server.read().await.clone()
}

async fn set_server(State(relay): State<Relay>, body: String) -> Response {
    let url = body.trim().trim_end_matches('/').to_string();
    if reqwest::Url::parse(&url).map_or(true, |u| !matches!(u.scheme(), "http" | "https") || u.host().is_none() || u.path() != "/") {
        return (StatusCode::BAD_REQUEST, "Use an address like http://192.168.1.20:8188").into_response();
    }
    if let Some(dir) = relay.config.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(&relay.config, &url) {
        return (StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save the address: {e}")).into_response();
    }
    *relay.server.write().await = url;
    // switching back to this PC starts ComfyUI from the saved folder, if there is one
    let _ = start_comfy(&relay).await;
    StatusCode::NO_CONTENT.into_response()
}

fn main() {
    let ours: Arc<Mutex<Option<Ours>>> = Arc::default();
    let ours_on_exit = ours.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(move |app| {
            let dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&dir)?;
            let config = dir.join("server.txt");
            let server = std::fs::read_to_string(&config)
                .map(|s| s.trim().to_string())
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DEFAULT_SERVER.to_string());
            let relay = Relay {
                server: Arc::new(RwLock::new(server)),
                config,
                http: reqwest::Client::new(),
                handle: app.handle().clone(),
                launch_cfg: dir.join("launch.json"),
                log: dir.join("comfyui.log"),
                ours,
                // Local, not Roaming: several GB of Python, PyTorch and ComfyUI
                engine_dir: app.path().app_local_data_dir()?.join("engine"),
                setup: Arc::default(),
            };
            let starter = relay.clone();
            tauri::async_runtime::spawn(async move {
                // a failure shows up in the studio's server popover (status "off" plus the reason on Start)
                let _ = start_comfy(&starter).await;
            });
            let router = Router::new()
                .route("/ws", get(ws_route))
                .route("/__desktop/server", get(get_server).post(set_server))
                .route("/__desktop/comfy", get(comfy_status).post(set_comfy))
                .route("/__desktop/comfy/detect", get(detect_comfy))
                .route("/__desktop/browse", post(browse))
                .route("/__desktop/engine/install", post(install_engine))
                .route("/__desktop/engine/output", post(open_output))
                .fallback(fallback)
                .with_state(relay);
            let router = guarded(router);
            let listener = tauri::async_runtime::block_on(tokio::net::TcpListener::bind(("127.0.0.1", PORT)))
                .map_err(|e| format!("Port {PORT} is in use by another program, so Comfy Studio cannot start: {e}"))?;
            tauri::async_runtime::spawn(async move {
                let _ = axum::serve(listener, router).await;
            });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(format!("http://127.0.0.1:{PORT}/").parse()?))
                .title("Comfy Studio")
                .inner_size(1600.0, 1000.0)
                .min_inner_size(900.0, 600.0)
                .maximized(true)
                .disable_drag_drop_handler() // on Windows Tauri's own handler keeps dropped files from the page
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Comfy Studio failed to start")
        .run(move |_, event| {
            // the ComfyUI this app started goes away with it; one started by EZi or a .bat is left alone
            // shortcut: a Manager "Restart" re-execs ComfyUI as a new process this app no longer tracks, so that one keeps running after exit
            if let RunEvent::Exit = event {
                if let Some(mut o) = ours_on_exit.lock().unwrap().take() {
                    launch::stop(&mut o.child);
                }
            }
        });
}
