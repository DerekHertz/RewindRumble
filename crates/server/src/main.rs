use std::net::SocketAddr;

use rewind_rumble_server::{net, run, startup_banner, AppState, Config};
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

fn bind_addr(var: &str, default: SocketAddr) -> SocketAddr {
    let Ok(raw) = std::env::var(var) else {
        return default;
    };
    raw.trim()
        .parse()
        .unwrap_or_else(|e| panic!("{var}={raw:?} is not a valid host:port ({e})"))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let gm_addr = bind_addr("RR_GM_BIND", SocketAddr::from(([127, 0, 0, 1], 3001)));
    // Defaults to the GM listener's address: a LAN-wide GM listener gets a
    // LAN-wide, guest-only submit listener for Wi-Fi invite links.
    let submit_addr = bind_addr("RR_SUBMIT_BIND", net::default_submit_bind(gm_addr));
    if gm_addr.port() == submit_addr.port() {
        panic!("RR_GM_BIND and RR_SUBMIT_BIND must use different ports");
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
    for line in startup_banner(gm_addr, submit_addr, &config) {
        tracing::info!("{line}");
    }

    if let Err(e) = run(state, gm, submit).await {
        eprintln!("server error: {e}");
        std::process::exit(1);
    }
}
