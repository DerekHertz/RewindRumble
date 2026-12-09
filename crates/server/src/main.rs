use std::net::SocketAddr;

use rewind_rumble_server::{run_until, tunnel, AppState, Config};
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

fn bind_addr(var: &str, default: &str) -> SocketAddr {
    let raw = std::env::var(var).unwrap_or_else(|_| default.to_string());
    raw.parse()
        .unwrap_or_else(|e| panic!("{var}={raw:?} is not a valid host:port ({e})"))
}

/// Resolves on Ctrl+C (`SIGINT`) or, on Unix, `SIGTERM` (systemd, `kill`,
/// Docker): the server then stops the quick tunnel and drains (#133).
async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(e) = tokio::signal::ctrl_c().await {
            tracing::warn!("no Ctrl+C handler ({e})");
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(e) => {
                tracing::warn!("no SIGTERM handler ({e})");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {}
        () = term => {}
    }
    tracing::info!("Shutting down: stopping the public link, then the listeners");
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let gm_addr = bind_addr("RR_GM_BIND", "127.0.0.1:3001");
    let submit_addr = bind_addr("RR_SUBMIT_BIND", "127.0.0.1:3002");
    if gm_addr.port() == submit_addr.port() {
        panic!("RR_GM_BIND and RR_SUBMIT_BIND must use different ports");
    }
    if let Some(why) = rewind_rumble_server::gm_bind_refusal(gm_addr) {
        eprintln!("{why}");
        std::process::exit(2);
    }
    if !gm_addr.ip().is_loopback() {
        tracing::warn!(
            "GM listener bound to {gm_addr}: GM Studio is reachable from your LAN (tunnel/proxy traffic is still refused)"
        );
    }

    let config = Config::from_env(gm_addr, submit_addr);
    let state = match AppState::new(config.clone()) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("failed to open data dir {:?}: {e}", config.data_dir);
            std::process::exit(1);
        }
    };
    let gm = TcpListener::bind(gm_addr).await.expect("bind GM listener");
    let submit = TcpListener::bind(submit_addr).await.expect("bind submit listener");
    tracing::info!("GM Studio + local app  → http://{gm_addr}  (never tunnel this port)");
    tracing::info!("Guest port             → http://{submit_addr}  (/submit + /play with the room join code; the only port safe to tunnel)");
    match (&config.quick_tunnel, &config.public_base_url) {
        // #133: the Wi-Fi link until the quick tunnel passes its self-probe.
        (Some(_), _) => tracing::info!("Live room join URL     → {}/play until the quick tunnel is up", config.lan_app_base_url),
        // The code itself is never logged: GM Studio shows it.
        (None, Some(base)) => tracing::info!("Public join URL        → {base}/play?room=<code shown in GM Studio>"),
        (None, None) => tracing::info!("Live room join URL     → {}/play", config.lan_app_base_url),
    }
    tracing::info!("Data directory         → {:?}", config.data_dir);

    if let Err(e) = run_until(state, gm, submit, tunnel::Prober::https(), shutdown_signal()).await {
        eprintln!("server error: {e}");
        std::process::exit(1);
    }
}
