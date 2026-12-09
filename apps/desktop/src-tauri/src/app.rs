//! The Tauri shell: boots the embedded server before any window exists, then
//! points GM Studio at it and wires the native menu.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

use crate::{
    bind_addr_from_env, bind_listeners, build_config, repo_root, resolve_data_dir, resolve_resources,
    start_embedded_server, EmbeddedServer, DEFAULT_GM_BIND, DEFAULT_SUBMIT_BIND,
};

/// GM Studio (Load Demo Family, invites, decks): the main window's home.
const GM_STUDIO: &str = "/gm/studio";
/// The live-show remote.
const LIVE_REMOTE: &str = "/gm";
const TV_STAGE: &str = "/tv";

struct WindowSpec {
    label: &'static str,
    title: &'static str,
    size: (f64, f64),
    min_size: Option<(f64, f64)>,
}

const MAIN: WindowSpec = WindowSpec {
    label: "main",
    title: "Rewind Rumble — GM Studio",
    size: (1280.0, 760.0),
    min_size: Some((900.0, 600.0)),
};
const TV: WindowSpec = WindowSpec {
    label: "tv",
    title: "Rewind Rumble — TV Stage",
    size: (1280.0, 720.0),
    min_size: None,
};

/// Owns the Tokio runtime the server runs on; dropped at process exit.
struct Embedded {
    server: EmbeddedServer,
    _rt: tokio::runtime::Runtime,
}

struct ServerSlot(Mutex<Option<Embedded>>);

fn boot(app: &AppHandle) -> Result<Embedded, String> {
    let gm_want = bind_addr_from_env("RR_GM_BIND", DEFAULT_GM_BIND)?;
    // DER-86: a bind to one LAN address would lock the laptop out of /gm.
    if let Some(why) = rewind_rumble_server::gm_bind_refusal(gm_want) {
        return Err(why);
    }
    let submit_want = bind_addr_from_env("RR_SUBMIT_BIND", DEFAULT_SUBMIT_BIND)?;
    let res = resolve_resources(
        app.path().resource_dir().ok().as_deref(),
        &repo_root(),
        std::env::var_os("RR_WEB_DIST").map(PathBuf::from),
        std::env::var_os("RR_DEMO_PATH").map(PathBuf::from),
    )?;
    let data_dir = resolve_data_dir(
        std::env::var_os("RR_DATA_DIR").map(PathBuf::from),
        app.path().app_data_dir().ok().as_deref(),
    )
    .map_err(|e| format!("could not create data dir: {e}"))?;
    let listeners = bind_listeners(gm_want, submit_want).map_err(|e| format!("could not bind listeners: {e}"))?;
    let config = build_config(listeners.ports(), data_dir, res);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("rr-server")
        .build()
        .map_err(|e| format!("could not start runtime: {e}"))?;
    let server = start_embedded_server(rt.handle(), listeners, config)?;
    tracing::info!("GM Studio   → {}", server.local_url(GM_STUDIO));
    tracing::info!("Submit API  → http://{}", server.submit_addr);
    tracing::info!("Join URL    → {}/play", server.lan_app_base_url);
    tracing::info!("Invites     → {}/submit", server.lan_submit_base_url);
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

/// Strips Windows' verbatim `\\?\` prefix (from `canonicalize`) so
/// `explorer.exe` gets a path it understands.
fn strip_verbatim_prefix(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = p.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        p.to_string()
    }
}

/// Absolute (canonical when it exists) form of `p`, so it can never be read
/// as a command-line flag.
fn absolute_path(p: &Path) -> PathBuf {
    let abs = std::fs::canonicalize(p)
        .or_else(|_| std::path::absolute(p))
        .unwrap_or_else(|_| Path::new(".").join(p));
    if cfg!(windows) {
        if let Some(s) = abs.to_str() {
            return PathBuf::from(strip_verbatim_prefix(s));
        }
    }
    abs
}

/// Program + argv that open the folder `path` in the OS file manager.
fn folder_open_command(path: &Path) -> (&'static str, Vec<OsString>) {
    let abs = absolute_path(path).into_os_string();
    if cfg!(target_os = "windows") {
        ("explorer", vec![abs])
    } else if cfg!(target_os = "macos") {
        ("open", vec!["--".into(), abs])
    } else {
        ("xdg-open", vec![abs])
    }
}

/// Program + argv that open an `http(s)://` URL in the default browser.
fn url_open_command(url: &Url) -> (&'static str, Vec<OsString>) {
    let program = if cfg!(target_os = "windows") {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    (program, vec![url.as_str().into()])
}

/// Spawns the opener with argv entries (no shell), reaping the child.
fn spawn_opener((program, args): (&str, Vec<OsString>)) {
    match Command::new(program).args(&args).spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || child.wait());
        }
        Err(e) => tracing::error!("could not run {program} {args:?}: {e}"),
    }
}

/// What to do to show `want` in a window whose current path is `current`
/// (`None` when the window does not exist, e.g. the user closed it).
#[derive(Debug, PartialEq, Eq)]
enum WindowAction {
    Create,
    Navigate,
    Focus,
}

fn window_action(current: Option<&str>, want: &str) -> WindowAction {
    match current {
        None => WindowAction::Create,
        Some(p) if p.trim_end_matches('/') == want.trim_end_matches('/') => WindowAction::Focus,
        Some(_) => WindowAction::Navigate,
    }
}

fn window_builder<'a, M: Manager<tauri::Wry>>(
    manager: &'a M,
    spec: &WindowSpec,
    url: WebviewUrl,
) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
    let mut b = WebviewWindowBuilder::new(manager, spec.label, url)
        .title(spec.title)
        .inner_size(spec.size.0, spec.size.1);
    if let Some((w, h)) = spec.min_size {
        b = b.min_inner_size(w, h);
    }
    b
}

/// Shows `path` in the window `spec`, recreating the window if it was closed.
fn show_window(app: &AppHandle, spec: &'static WindowSpec, path: &str) {
    let Some(target) = url(app, path) else { return };
    let existing = app.get_webview_window(spec.label);
    let current = existing
        .as_ref()
        .map(|w| w.url().map(|u| u.path().to_string()).unwrap_or_default());
    match (window_action(current.as_deref(), path), existing) {
        (WindowAction::Create, _) | (_, None) => {
            let app = app.clone();
            // Building a window from an event handler can deadlock on Windows; hop threads.
            std::thread::spawn(move || {
                if let Err(e) = window_builder(&app, spec, WebviewUrl::External(target)).build() {
                    tracing::error!("could not open {} window: {e}", spec.label);
                }
            });
        }
        (action, Some(w)) => {
            if action == WindowAction::Navigate {
                let _ = w.navigate(target);
            }
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

/// Drains the embedded server and drops its runtime; idempotent.
fn stop_server(app: &AppHandle) {
    let Some(slot) = app.try_state::<ServerSlot>() else { return };
    let taken = slot.0.lock().ok().and_then(|mut g| g.take());
    if let Some(mut e) = taken {
        let outcome = e.server.stop();
        tracing::info!("embedded server stopped: {outcome:?}");
        // Dropping the runtime here (off any async context) joins its workers.
        drop(e);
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
        .item(
            &MenuItemBuilder::with_id("focus_gm", "Open GM Studio (/gm/studio)")
                .accelerator("CmdOrCtrl+G")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("open_remote", "Open Live Remote (/gm)")
                .accelerator("CmdOrCtrl+L")
                .build(app)?,
        )
        .item(&MenuItemBuilder::with_id("open_tv", "Open TV Stage (/tv)").accelerator("CmdOrCtrl+T").build(app)?)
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
        "focus_gm" => show_window(app, &MAIN, GM_STUDIO),
        "open_remote" => show_window(app, &MAIN, LIVE_REMOTE),
        "open_tv" => show_window(app, &TV, TV_STAGE),
        "open_tv_browser" => {
            if let Some(u) = url(app, TV_STAGE) {
                spawn_opener(url_open_command(&u));
            }
        }
        "open_data" | "open_data_show" => {
            if let Some(dir) = with_server(app, |s| s.data_dir.clone()) {
                spawn_opener(folder_open_command(&dir));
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
                Ok(e) => WebviewUrl::External(Url::parse(&e.server.local_url(GM_STUDIO))?),
                Err(_) => WebviewUrl::App("index.html".into()),
            };
            let mut builder = window_builder(app, &MAIN, main_url);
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
    app.run(|app, event| match event {
        // Closing the last window (or Quit) exits: drain the server first so
        // no port outlives the app.
        RunEvent::ExitRequested { .. } | RunEvent::Exit => stop_server(app),
        _ => {}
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
    use super::*;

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

    #[test]
    fn closed_windows_are_recreated_and_routes_are_exact() {
        assert_eq!(window_action(None, GM_STUDIO), WindowAction::Create);
        assert_eq!(window_action(Some("/gm/studio"), GM_STUDIO), WindowAction::Focus);
        assert_eq!(window_action(Some("/gm/studio/"), GM_STUDIO), WindowAction::Focus);
        assert_eq!(window_action(Some("/gm"), GM_STUDIO), WindowAction::Navigate);
        assert_eq!(window_action(Some("/gm/studio"), LIVE_REMOTE), WindowAction::Navigate);
        assert_eq!(window_action(Some(""), TV_STAGE), WindowAction::Navigate);
        assert_eq!(window_action(Some("/tv"), TV_STAGE), WindowAction::Focus);
    }

    #[test]
    fn open_data_folder_never_passes_a_dash_path_as_a_flag() {
        let (program, args) = folder_open_command(Path::new("-n"));
        assert!(!program.is_empty());
        let target = PathBuf::from(args.last().unwrap());
        assert!(target.is_absolute(), "{target:?}");
        assert!(target.ends_with("-n"), "{target:?}");
        for a in &args {
            let s = a.to_string_lossy();
            assert!(s == "--" || !s.starts_with('-'), "{args:?}");
        }
        if cfg!(target_os = "macos") {
            assert_eq!(args[0], "--");
        }
        assert!(!target.to_string_lossy().starts_with(r"\\?\"), "{target:?}");
    }

    #[test]
    fn canonical_existing_dirs_drop_the_verbatim_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let (_, args) = folder_open_command(dir.path());
        let target = args.last().unwrap().to_string_lossy().into_owned();
        assert!(!target.starts_with(r"\\?\"), "{target}");
        assert!(Path::new(&target).is_dir(), "{target}");
    }

    #[test]
    fn strip_verbatim_prefix_handles_drive_and_unc_paths() {
        assert_eq!(strip_verbatim_prefix(r"\\?\C:\Users\x"), r"C:\Users\x");
        assert_eq!(strip_verbatim_prefix(r"\\?\UNC\srv\share\d"), r"\\srv\share\d");
        assert_eq!(strip_verbatim_prefix(r"C:\plain"), r"C:\plain");
        assert_eq!(strip_verbatim_prefix("/usr/x"), "/usr/x");
    }

    #[test]
    fn url_opener_passes_the_url_verbatim() {
        let u = Url::parse("http://127.0.0.1:3001/tv").unwrap();
        let (_, args) = url_open_command(&u);
        assert_eq!(args, vec![OsString::from("http://127.0.0.1:3001/tv")]);
    }
}
