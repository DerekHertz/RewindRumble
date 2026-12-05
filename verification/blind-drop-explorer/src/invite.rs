//! Property GI (PR #123): Wi-Fi invite links send a guest to the guest-only
//! submit listener, never to the GM listener, and never to an address phones
//! cannot dial.
//!
//! Every combination below runs through the REAL resolver (`net::lan_bases`,
//! shared by the server binary and the desktop app) and the REAL GM overview
//! handler, which is what GM Studio builds invite links from. The oracle is the
//! explorer's own reading of the advertised URL, never the resolver's word:
//! * a non-empty Wi-Fi invite names the submit listener's port, never the GM
//!   listener's (an explicit tunnel override on another port is the operator's);
//! * its host is never a wildcard, never loopback unless BOTH listeners are
//!   loopback-only, never VPN/CGNAT (100.64.0.0/10), never link-local, and never
//!   IPv4 for an IPv6 listener;
//! * an empty invite (no Wi-Fi address) always comes with a reason for the log.
//!
//! Combined with GG (every GM route on the submit listener is a 404 with no GM
//! data, including for a LAN guest holding a valid invite), a guest who follows
//! an invite never reaches a GM API.

use std::net::{IpAddr, SocketAddr};

use axum::body::Body;
use axum::http::{Method, Request};
use rewind_rumble_server::net::{lan_bases, HostAddrs};
use rewind_rumble_server::{gm_app, AppState, Config};
use serde_json::Value;

use crate::explore::Violation;
use crate::world::{send, with_peer};

const GM_BINDS: [&str; 6] = ["127.0.0.1:3001", "0.0.0.0:3001", "192.168.1.20:3001", "[::]:3001", "[::1]:3001", "100.87.0.2:3001"];
const SUBMIT_BINDS: [&str; 7] = [
    "127.0.0.1:3002",
    "0.0.0.0:3002",
    "192.168.1.20:3002",
    "[::]:3002",
    "[::1]:3002",
    "100.87.0.2:3002",
    "169.254.7.7:3002",
];
/// `None` = no override. The GM-port one must be ignored; a tunnel is kept.
const SUBMIT_OVERRIDES: [Option<&str>; 4] = [
    None,
    Some("http://192.168.1.20:3001"),
    Some("http://derek-pc:3001/"),
    Some("https://family.trycloudflare.com"),
];

fn ip(s: &str) -> IpAddr {
    s.parse().unwrap()
}

/// Networks a family laptop can be on.
fn networks() -> Vec<(&'static str, HostAddrs)> {
    let v4 = |s: &str| Some(s.parse().unwrap());
    let v6 = |s: &str| Some(s.parse().unwrap());
    vec![
        ("home-wifi", HostAddrs { route_v4: v4("192.168.1.20"), route_v6: v6("fd00::20"), interfaces: vec![ip("192.168.1.20"), ip("fd00::20"), ip("fe80::20")] }),
        // A VPN owns the default route; the Wi-Fi adapter is still there.
        ("vpn-route", HostAddrs { route_v4: v4("100.87.0.2"), route_v6: None, interfaces: vec![ip("100.87.0.2"), ip("172.20.240.1"), ip("10.11.12.16")] }),
        ("vpn-only", HostAddrs { route_v4: v4("100.87.0.2"), route_v6: None, interfaces: vec![ip("100.87.0.2")] }),
        ("ipv4-only", HostAddrs { route_v4: v4("10.0.0.5"), route_v6: None, interfaces: vec![ip("10.0.0.5"), ip("fe80::5")] }),
        ("ipv6-global", HostAddrs { route_v4: None, route_v6: v6("2001:db8::5"), interfaces: vec![ip("2001:db8::5")] }),
        ("offline", HostAddrs::default()),
    ]
}

/// Why `url` (advertised for a listener bound to `bind`) is not a link a phone
/// on the home Wi-Fi can follow to that listener, or `None` if it is.
fn bad_link(url: &str, bind: SocketAddr, gm: SocketAddr) -> Option<String> {
    let Some(authority) = url.strip_prefix("http://") else {
        return Some(format!("{url:?} is not an http://host:port URL"));
    };
    let Ok(host) = authority.parse::<SocketAddr>() else {
        return Some(format!("{url:?} is not an http://ip:port URL"));
    };
    let h = host.ip();
    let both_loopback = gm.ip().is_loopback() && bind.ip().is_loopback();
    let cgnat = matches!(h, IpAddr::V4(v4) if v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64);
    let link_local = match h {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) == 0xfe80,
    };
    if host.port() != bind.port() {
        Some(format!("{url} names port {}, not this listener's {}", host.port(), bind.port()))
    } else if h.is_unspecified() {
        Some(format!("{url} is a wildcard address"))
    } else if h.is_loopback() && !both_loopback {
        Some(format!("{url} is loopback while the GM listener {gm} is not"))
    } else if cgnat {
        Some(format!("{url} is a VPN/CGNAT address"))
    } else if link_local {
        Some(format!("{url} is link-local"))
    } else if bind.is_ipv6() && h.is_ipv4() {
        Some(format!("{url} is IPv4 but the listener {bind} is IPv6"))
    } else {
        None
    }
}

/// Returns (cases checked, violations, self-check failures).
pub fn run() -> (usize, Vec<Violation>, Vec<String>) {
    let mut out = Vec::new();
    let mut self_fail = Vec::new();
    let mut cases = 0;
    let (mut linked, mut unreachable, mut gm_port_overrides) = (0, 0, 0);
    for (net_name, host) in networks() {
        for gm in GM_BINDS {
            for sub in SUBMIT_BINDS {
                for over in SUBMIT_OVERRIDES {
                    let (gm, sub): (SocketAddr, SocketAddr) = (gm.parse().unwrap(), sub.parse().unwrap());
                    cases += 1;
                    let b = lan_bases(gm, sub, None, over, &host);
                    let key = |what: &str| format!("GI|{net_name}|{what}");
                    let ctx = format!("network {net_name}, GM {gm}, submit {sub}, override {over:?}");
                    let invite = b.submit.as_str();
                    let tunnel = over.is_some_and(|o| o.starts_with("https://family."));
                    let names_gm_port = over.is_some_and(|o| o.trim_end_matches('/').ends_with(&format!(":{}", gm.port())));
                    gm_port_overrides += usize::from(names_gm_port);
                    if tunnel {
                        if invite != "https://family.trycloudflare.com" {
                            out.push(Violation { key: key("tunnel-override-lost"), detail: format!("{ctx}: invite {invite:?}") });
                        }
                    } else if invite.is_empty() {
                        unreachable += 1;
                        if b.problems.is_empty() {
                            out.push(Violation { key: key("silent-no-link"), detail: format!("{ctx}: no invite link and no reason") });
                        }
                    } else {
                        linked += 1;
                        if let Some(why) = bad_link(invite, sub, gm) {
                            out.push(Violation { key: key("invite"), detail: format!("{ctx}: {why}") });
                        }
                    }
                    if !b.app.is_empty() {
                        if let Some(why) = bad_link(&b.app, gm, gm) {
                            out.push(Violation { key: key("join-url"), detail: format!("{ctx}: join URL {why}") });
                        }
                    }
                }
            }
        }
    }
    // The grid must exercise every branch, or a pass proves little.
    if linked == 0 || unreachable == 0 || gm_port_overrides == 0 {
        self_fail.push(format!("GI grid coverage: {linked} linked, {unreachable} unreachable, {gm_port_overrides} GM-port overrides (each must be > 0)"));
    }
    self_fail.extend(overview_carries_the_resolved_invite());
    (cases, out, self_fail)
}

/// End to end: GM Studio reads the invite base from the real overview handler,
/// so it must hand out exactly what the resolver chose (here the Wi-Fi address
/// on the submit port, not the GM port).
fn overview_carries_the_resolved_invite() -> Vec<String> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut config = Config::new(dir.path().join("local"));
        let host = &networks()[0].1;
        config.set_lan_bases(lan_bases("0.0.0.0:3001".parse().unwrap(), "0.0.0.0:3002".parse().unwrap(), None, None, host));
        let state = AppState::new(config).expect("open store");
        let req = Request::builder().method(Method::GET).uri("/api/gm/overview").header("host", "localhost:3001").body(Body::empty()).unwrap();
        let (s, body) = send(gm_app(state), with_peer(req, "127.0.0.1:41000")).await;
        let got = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["lanSubmitBaseUrl"].as_str().map(str::to_string));
        if s == 200 && got.as_deref() == Some("http://192.168.1.20:3002") {
            vec![]
        } else {
            vec![format!("GI control: GET /api/gm/overview returned {s} lanSubmitBaseUrl {got:?}; expected \"http://192.168.1.20:3002\"")]
        }
    })
}
