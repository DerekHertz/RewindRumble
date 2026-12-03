//! The Tauri shell: boots the embedded server before any window exists, then
//! points GM Studio at it and wires the native menu.

use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

use crate::{
    bind_addr_from_env, bind_listeners, build_config, repo_root, resolve_data_dir, resolve_resources,
    start_embedded_server, EmbeddedServer, DEFAULT_GM_BIND, DEFAULT_SUBMIT_BIND,
};

const MAIN: &str = "main";
const TV: &str = "tv";

/// Owns the Tokio runtime the server runs on; dropped at process exit.
struct Embedded {
    server: EmbeddedServer,
    _rt: tokio::runtime::Runtime,
}

struct ServerSlot(Mutex<Option<Embedded>>);

fn boot(app: &AppHandle) -> Result<Embedded, String> {
    let gm_want = bind_addr_from_env("RR_GM_BIND", DEFAULT_GM_BIND)?;
    let submit_want = bind_addr_from_env("RR_SUBMIT_BIND", DEFAULT_SUBMIT_BIND)?;
    let listeners = bind_listeners(gm_want, submit_want).map_err(|e| format!("could not bind listeners: {e}"))?;
    let data_dir = resolve_data_dir(
        std::env::var_os("RR_DATA_DIR").map(PathBuf::from),
        app.path().app_data_dir().ok().as_deref(),
    )
    .map_err(|e| format!("could not create data dir: {e}"))?;
    let res = resolve_resources(
        app.path().resource_dir().ok().as_deref(),
        &repo_root(),
        std::env::var_os("RR_WEB_DIST").map(PathBuf::from),
        std::env::var_os("RR_DEMO_PATH").map(PathBuf::from),
    );
    if res.web_dist.is_none() {
        return Err("web app build not found (run `pnpm --filter @rewind-rumble/web build`)".into());
    }
    let config = build_config(listeners.gm_addr, listeners.submit_addr, data_dir, res);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("rr-server")
        .build()
        .map_err(|e| format!("could not start runtime: {e}"))?;
    let server = start_embedded_server(rt.handle(), listeners, config)?;
    tracing::info!("GM Studio   → {}", server.local_url("/gm"));
    tracing::info!("Submit API  → http://{}", server.submit_addr);
    tracing::info!("Join URL    → {}/play", server.lan_app_base_url);
    tracing::info!("Data dir    → {:?}", server.data_dir);
    Ok(Embedded { server, _rt: rt })
}

fn with_server<T>(app: &AppHandle, f: impl FnOnce(&EmbeddedServer) -> T) -> Option<T> {
    let slot = app.state::<ServerSlot>();
    let guard = slot.0.lock().ok()?;
    guard.as_ref().map(|e| f(&e.server))
}

fn url(app: &AppHandle, path: &str) -> Option<Url> {
    with_server(app, |s| s.local_url(path)).and_then(|u| Url::parse(&u).ok())
}

/// Opens a URL or folder with the OS default handler. The target is passed as
/// a single argv entry (no shell), so paths/URLs can't inject commands.
fn open_external(target: &str) {
    #[cfg(target_os = "windows")]
    let mut cmd = Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    match cmd.arg(target).spawn() {
        // Reap the child so it never lingers as a zombie.
        Ok(mut child) => {
            std::thread::spawn(move || child.wait());
        }
        Err(e) => tracing::error!("could not open {target}: {e}"),
    }
}

fn open_tv_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(TV) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let Some(tv) = url(app, "/tv") else { return };
    let app = app.clone();
    // Building a window from an event handler can deadlock on Windows; hop threads.
    std::thread::spawn(move || {
        if let Err(e) = WebviewWindowBuilder::new(&app, TV, WebviewUrl::External(tv))
            .title("Rewind Rumble — TV Stage")
            .inner_size(1280.0, 720.0)
            .build()
        {
            tracing::error!("could not open TV window: {e}");
        }
    });
}

fn focus_gm(app: &AppHandle) {
    let (Some(w), Some(gm)) = (app.get_webview_window(MAIN), url(app, "/gm")) else {
        return;
    };
    if w.url().map(|u| u.path() != "/gm").unwrap_or(true) {
        let _ = w.navigate(gm);
    }
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

fn stop_server(app: &AppHandle) {
    if let Some(slot) = app.try_state::<ServerSlot>() {
        if let Ok(mut g) = slot.0.lock() {
            if let Some(e) = g.take() {
                e.server.stop();
                // Dropping the runtime here (off any async context) joins its workers.
                drop(e);
            }
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let quit = MenuItemBuilder::with_id("quit", "Quit Rewind Rumble")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Rewind Rumble")
        .item(&MenuItemBuilder::with_id("open_data", "Open Data Folder").build(app)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&quit)
        .build()?;
    let show = SubmenuBuilder::new(app, "Show")
        .item(&MenuItemBuilder::with_id("open_tv", "Open TV Stage (/tv)").accelerator("CmdOrCtrl+T").build(app)?)
        .item(&MenuItemBuilder::with_id("focus_gm", "Focus GM Studio (/gm)").accelerator("CmdOrCtrl+G").build(app)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&MenuItemBuilder::with_id("open_tv_browser", "Open TV in Browser").build(app)?)
        .item(&MenuItemBuilder::with_id("open_data_show", "Open Data Folder").build(app)?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    MenuBuilder::new(app).items(&[&app_menu, &edit, &show]).build()
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open_tv" => open_tv_window(app),
        "focus_gm" => focus_gm(app),
        "open_tv_browser" => {
            if let Some(u) = url(app, "/tv") {
                open_external(u.as_str());
            }
        }
        "open_data" | "open_data_show" => {
            if let Some(dir) = with_server(app, |s| s.data_dir.clone()) {
                open_external(&dir.to_string_lossy());
            }
        }
        "quit" => {
            stop_server(app);
            app.exit(0);
        }
        _ => {}
    }
}


/// Entry point used by `main.rs`.
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let booted = boot(&handle);
            let main_url = match &booted {
                Ok(e) => WebviewUrl::External(Url::parse(&e.server.local_url("/gm"))?),
                Err(_) => WebviewUrl::App("index.html".into()),
            };
            let mut builder = WebviewWindowBuilder::new(app, MAIN, main_url)
                .title("Rewind Rumble — GM Studio")
                .inner_size(1280.0, 760.0)
                .min_inner_size(900.0, 600.0);
            match booted {
                Ok(e) => {
                    app.manage(ServerSlot(Mutex::new(Some(e))));
                }
                Err(msg) => {
                    tracing::error!("startup failed: {msg}");
                    app.manage(ServerSlot(Mutex::new(None)));
                    let js = format!("window.__RR_STARTUP_ERROR__ = {};", js_string(&msg));
                    builder = builder.initialization_script(&js);
                }
            }
            builder.build()?;
            app.set_menu(build_menu(&handle)?)?;
            Ok(())
        })
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .build(tauri::generate_context!())
        .expect("failed to build Rewind Rumble desktop app");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            stop_server(app);
        }
    });
}

/// Encodes `s` as a JS string literal (JSON is a JS subset since ES2019).
fn js_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '<' => out.push_str("\\u003c"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::js_string;

    #[test]
    fn js_string_escapes_breakouts() {
        // Built from code points to keep the test readable: a " b BACKSLASH c LF </s>
        let bs = char::from(92);
        let input: String = ['a', '"', 'b', bs, 'c', char::from(10), '<', '/', 's', '>'].iter().collect();
        let out = js_string(&input);
        assert!(!out.contains('<'), "{out}");
        assert!(!out.contains(char::from(10)), "{out}");
        assert!(out.contains(&format!("{bs}u003c/s>")), "{out}");
        assert!(out.contains(&format!("{bs}u000a")), "{out}");
        assert!(out.contains(&format!("a{bs}\"b{bs}{bs}c")), "{out}");
        assert!(out.starts_with('"') && out.ends_with('"'));
    }
}
