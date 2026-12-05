//! Which addresses phones on the home Wi-Fi are told to use. The server binary
//! and the desktop app both resolve them here, so the two cannot drift.
//!
//! Invites always point at the submit listener (guest-only routes); the GM
//! listener's port never appears in an invite.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// Port the submit listener uses when `RR_SUBMIT_BIND` is not set.
pub const DEFAULT_SUBMIT_PORT: u16 = 3002;

/// What this machine's network looks like, as far as picking a LAN address goes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostAddrs {
    /// Source address the OS uses for the default IPv4 route.
    pub route_v4: Option<Ipv4Addr>,
    /// Source address the OS uses for the default IPv6 route.
    pub route_v6: Option<Ipv6Addr>,
    /// Addresses of interfaces that are up and not point-to-point (VPN) links.
    pub interfaces: Vec<IpAddr>,
}

impl HostAddrs {
    /// Reads the route table and interface list. Sends no packets.
    pub fn probe() -> Self {
        // Connecting a UDP socket only consults the route table. The targets are
        // documentation addresses (RFC 5737 / RFC 3849): routed via the default route.
        let route = |bind: SocketAddr, target: SocketAddr| {
            let s = std::net::UdpSocket::bind(bind).ok()?;
            s.connect(target).ok()?;
            Some(s.local_addr().ok()?.ip())
        };
        let route_v4 = match route(SocketAddr::from(([0, 0, 0, 0], 0)), SocketAddr::from(([192, 0, 2, 1], 9))) {
            Some(IpAddr::V4(ip)) => Some(ip),
            _ => None,
        };
        let route_v6 = match route(
            SocketAddr::new(Ipv6Addr::UNSPECIFIED.into(), 0),
            SocketAddr::new(Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1).into(), 9),
        ) {
            Some(IpAddr::V6(ip)) => Some(ip),
            _ => None,
        };
        let interfaces = if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .filter(|i| i.is_oper_up() && !i.is_p2p() && !i.is_loopback())
            .map(|i| i.ip())
            .collect();
        Self { route_v4, route_v6, interfaces }
    }
}

/// The base URLs phones on the home network are given.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LanBases {
    /// GM listener: the TV's join QR (`<app>/play`). Empty when no phone can reach it.
    pub app: String,
    /// Submit listener: `/submit?invite=` links. Empty when no phone can reach it.
    pub submit: String,
    /// Why a base is empty or an override was ignored, for the startup log.
    pub problems: Vec<String>,
}

/// `RR_SUBMIT_BIND`'s default: the GM listener's address on the submit port, so
/// a LAN-wide GM listener comes with a LAN-wide (guest-only) submit listener and
/// a loopback-only one stays loopback-only.
pub fn default_submit_bind(gm: SocketAddr) -> SocketAddr {
    SocketAddr::new(gm.ip(), DEFAULT_SUBMIT_PORT)
}

/// Resolves the LAN base URLs. A non-blank override wins (trimmed, trailing `/`
/// dropped), except a submit override on the GM listener's port. Otherwise:
/// * a wildcard bind advertises a private address of its OWN family (an `[::]`
///   socket is IPv6-only on Windows): the default route's, else another
///   adapter's. Never 0.0.0.0, loopback, link-local or a VPN/CGNAT address;
/// * a specific bind is advertised as-is unless it is VPN/CGNAT or link-local;
/// * a loopback bind is advertised only when the GM listener is loopback too
///   (a single-machine setup); next to a LAN-wide GM listener it means phones
///   cannot open the invites, so there is no link, only a reason.
pub fn lan_bases(
    gm: SocketAddr,
    submit: SocketAddr,
    app_env: Option<&str>,
    submit_env: Option<&str>,
    host: &HostAddrs,
) -> LanBases {
    let mut problems = Vec::new();
    let set = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(|s| s.trim_end_matches('/').to_string());
    let single_machine = gm.ip().is_loopback();
    let resolve = |listener: SocketAddr, var: &str, problems: &mut Vec<String>| match advertise(listener, single_machine, host) {
        Ok(url) => url,
        Err(why) => {
            problems.push(format!("{var}={listener}: {why}"));
            String::new()
        }
    };
    let app = set(app_env).unwrap_or_else(|| resolve(gm, "RR_GM_BIND", &mut problems));
    let submit = match set(submit_env) {
        Some(url) if explicit_port(&url) == Some(gm.port()) => {
            problems.push(format!(
                "RR_LAN_SUBMIT_BASE_URL is ignored: it names the GM port {}, and invites must use the guest-only submit listener",
                gm.port()
            ));
            resolve(submit, "RR_SUBMIT_BIND", &mut problems)
        }
        Some(url) => url,
        None => resolve(submit, "RR_SUBMIT_BIND", &mut problems),
    };
    LanBases { app, submit, problems }
}

fn advertise(listener: SocketAddr, single_machine: bool, host: &HostAddrs) -> Result<String, String> {
    let url = |ip: IpAddr| format!("http://{}", SocketAddr::new(ip, listener.port()));
    let ip = listener.ip();
    if ip.is_loopback() {
        return if single_machine {
            Ok(url(ip))
        } else {
            Err(format!(
                "loopback-only, so phones on Wi-Fi can't open these links. Bind it to the GM listener's address (e.g. {}:{}) or use an HTTPS tunnel",
                if listener.is_ipv6() { "[::]" } else { "0.0.0.0" },
                listener.port()
            ))
        };
    }
    let picked = match ip {
        IpAddr::V4(v4) if v4.is_unspecified() => host
            .route_v4
            .filter(is_wifi_v4)
            .or_else(|| host.interfaces.iter().filter_map(v4_of).filter(is_wifi_v4).min_by_key(v4_rank))
            .map(IpAddr::V4),
        IpAddr::V6(v6) if v6.is_unspecified() => host
            .route_v6
            .filter(is_wifi_v6)
            .or_else(|| host.interfaces.iter().filter_map(v6_of).filter(is_wifi_v6).min_by_key(v6_rank))
            .map(IpAddr::V6),
        IpAddr::V4(v4) if is_cgnat(v4) || v4.is_link_local() => None,
        IpAddr::V6(v6) if v6.is_unicast_link_local() => None,
        specific => Some(specific),
    };
    picked.map(url).ok_or_else(|| {
        format!(
            "no Wi-Fi/LAN {} address phones can dial (only VPN, loopback, link-local or no network). Join the home Wi-Fi, or set RR_LAN_APP_BASE_URL / RR_LAN_SUBMIT_BASE_URL",
            if ip.is_ipv6() { "IPv6" } else { "IPv4" }
        )
    })
}

fn v4_of(ip: &IpAddr) -> Option<Ipv4Addr> {
    match ip {
        IpAddr::V4(v4) => Some(*v4),
        IpAddr::V6(_) => None,
    }
}

fn v6_of(ip: &IpAddr) -> Option<Ipv6Addr> {
    match ip {
        IpAddr::V6(v6) if v6.to_ipv4_mapped().is_none() => Some(*v6),
        _ => None,
    }
}

/// 100.64.0.0/10: carrier-grade NAT, and the range Tailscale and similar VPNs use.
fn is_cgnat(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (b & 0xc0) == 64
}

/// RFC 1918 home/office addresses (which excludes VPN/CGNAT, loopback and link-local).
fn is_wifi_v4(ip: &Ipv4Addr) -> bool {
    ip.is_private()
}

/// Home routers hand out 192.168/16 or 10/8; 172.16/12 is mostly Hyper-V,
/// WSL and Docker switches on a Windows PC.
fn v4_rank(ip: &Ipv4Addr) -> u8 {
    match ip.octets() {
        [192, 168, ..] => 0,
        [10, ..] => 1,
        _ => 2,
    }
}

/// ULA (fc00::/7) or global unicast (2000::/3): dialable without a zone id.
fn is_wifi_v6(ip: &Ipv6Addr) -> bool {
    let seg0 = ip.segments()[0];
    (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xe000) == 0x2000
}

fn v6_rank(ip: &Ipv6Addr) -> u8 {
    u8::from((ip.segments()[0] & 0xfe00) != 0xfc00)
}

/// The explicit `:port` of a URL's authority, if any.
fn explicit_port(url: &str) -> Option<u16> {
    let origin = log_origin(url);
    let authority = origin.split_once("://").map_or(origin.as_str(), |(_, a)| a);
    let (host, port) = authority.rsplit_once(':')?;
    if host.contains(':') && !host.ends_with(']') {
        return None; // a bare IPv6 address, no port
    }
    port.parse().ok()
}

/// `scheme://host[:port]` of `url`, for logs: no userinfo, path, query or fragment.
pub fn log_origin(url: &str) -> String {
    let url = url.trim();
    let (scheme, rest) = match url.split_once("://") {
        Some((s, r)) => (Some(s), r),
        None => (None, url),
    };
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    match (scheme, host) {
        (_, "") => "(none)".to_string(),
        (Some(s), h) => format!("{s}://{h}"),
        (None, h) => h.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    /// A home PC: Wi-Fi on 192.168.1.20 / fd00::20 holds the default routes.
    fn home() -> HostAddrs {
        HostAddrs {
            route_v4: Some("192.168.1.20".parse().unwrap()),
            route_v6: Some("fd00::20".parse().unwrap()),
            interfaces: vec![ip("192.168.1.20"), ip("fd00::20"), ip("fe80::20")],
        }
    }

    fn host_of(url: &str) -> SocketAddr {
        url.strip_prefix("http://").and_then(|h| h.parse().ok()).unwrap_or_else(|| panic!("not http://ip:port: {url:?}"))
    }

    /// Codex #123 finding 1: on Windows an `[::]` socket is IPv6-only, so an IPv4
    /// URL for it is refused (ECONNREFUSED) while IPv6 works.
    #[test]
    fn an_ipv6_only_listener_never_gets_an_ipv4_link() {
        let b = lan_bases(addr("[::]:3001"), addr("[::]:3002"), None, None, &home());
        assert_eq!(b.app, "http://[fd00::20]:3001");
        assert_eq!(b.submit, "http://[fd00::20]:3002");

        // No IPv6 address phones can dial (only link-local, which needs a zone id):
        // say so, never fall back to IPv4 or loopback.
        let v4_only = HostAddrs { route_v6: None, interfaces: vec![ip("192.168.1.20"), ip("fe80::20")], ..home() };
        let b = lan_bases(addr("[::]:3001"), addr("[::]:3002"), None, None, &v4_only);
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("", ""));
        assert_eq!(b.problems.len(), 2, "{:?}", b.problems);
    }

    /// Codex #123 finding 3: a VPN that owns the route must not leak its
    /// 100.64.0.0/10 address into the links; with no route at all, never 0.0.0.0.
    #[test]
    fn wildcard_binds_advertise_the_wifi_address_never_a_vpn_or_0000() {
        let vpn = HostAddrs {
            route_v4: Some("100.87.0.2".parse().unwrap()),
            route_v6: None,
            // Windows lists Hyper-V / WSL switches (172.16.0.0/12) beside the real LAN.
            interfaces: vec![ip("100.87.0.2"), ip("172.20.240.1"), ip("10.11.12.16")],
        };
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), None, None, &vpn);
        assert_eq!(b.app, "http://10.11.12.16:3001");
        assert_eq!(b.submit, "http://10.11.12.16:3002");

        // The default route's own private address wins over other adapters.
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), None, None, &home());
        assert_eq!(b.submit, "http://192.168.1.20:3002");

        let offline = HostAddrs::default();
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), None, None, &offline);
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("", ""));
        assert!(b.problems.iter().all(|p| !p.contains("http://")), "{:?}", b.problems);
        assert_eq!(b.problems.len(), 2, "{:?}", b.problems);

        let only_vpn = HostAddrs { interfaces: vec![ip("100.87.0.2")], ..vpn };
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), None, None, &only_vpn);
        assert_eq!(b.submit, "");
    }

    /// Codex #123 security finding: invites go to the guest-only submit listener.
    /// The GM listener's port never appears in an invite, whatever the binds.
    #[test]
    fn invites_never_name_the_gm_port() {
        let gms = ["127.0.0.1:3001", "0.0.0.0:3001", "192.168.1.20:3001", "[::]:3001", "[::1]:3001"];
        let submits = ["127.0.0.1:3002", "0.0.0.0:3002", "192.168.1.20:3002", "[::]:3002", "[::1]:3002"];
        for gm in gms {
            for sub in submits {
                let b = lan_bases(addr(gm), addr(sub), None, None, &home());
                assert!(!b.submit.ends_with(":3001"), "GM {gm} + submit {sub}: invite {:?}", b.submit);
                if !b.submit.is_empty() {
                    assert_eq!(host_of(&b.submit).port(), 3002, "GM {gm} + submit {sub}");
                }
            }
        }
        // A loopback-only submit listener next to a LAN-wide GM listener: phones
        // can't open the invites, so there is no link (and a reason), not a broken one.
        let b = lan_bases(addr("0.0.0.0:3001"), addr("127.0.0.1:3002"), None, None, &home());
        assert_eq!(b.app, "http://192.168.1.20:3001");
        assert_eq!(b.submit, "");
        assert!(b.problems.iter().any(|p| p.contains("RR_SUBMIT_BIND")), "{:?}", b.problems);

        // An override aimed at the GM port is ignored.
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), None, Some("http://192.168.1.20:3001"), &home());
        assert_eq!(b.submit, "http://192.168.1.20:3002");
        assert!(b.problems.iter().any(|p| p.contains("RR_LAN_SUBMIT_BASE_URL")), "{:?}", b.problems);
    }

    #[test]
    fn single_machine_and_explicit_binds() {
        // Everything on loopback: the only reachable link is a loopback one.
        let b = lan_bases(addr("127.0.0.1:3001"), addr("127.0.0.1:3002"), None, None, &home());
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("http://127.0.0.1:3001", "http://127.0.0.1:3002"));
        assert!(b.problems.is_empty(), "{:?}", b.problems);
        // An explicit LAN bind is used as-is.
        let b = lan_bases(addr("192.168.1.20:3001"), addr("192.168.1.20:3002"), None, None, &home());
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("http://192.168.1.20:3001", "http://192.168.1.20:3002"));
        // An explicit VPN/CGNAT bind is not a Wi-Fi address.
        let b = lan_bases(addr("100.87.0.2:3001"), addr("100.87.0.2:3002"), None, None, &home());
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("", ""));
        // Overrides win, trimmed; blank ones are ignored.
        let b = lan_bases(
            addr("0.0.0.0:3001"),
            addr("0.0.0.0:3002"),
            Some(" http://derek-pc:3001/ "),
            Some("https://family.example/"),
            &home(),
        );
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("http://derek-pc:3001", "https://family.example"));
        let b = lan_bases(addr("0.0.0.0:3001"), addr("0.0.0.0:3002"), Some("  "), Some(""), &home());
        assert_eq!((b.app.as_str(), b.submit.as_str()), ("http://192.168.1.20:3001", "http://192.168.1.20:3002"));
    }

    #[test]
    fn the_submit_listener_follows_the_gm_bind_by_default() {
        assert_eq!(default_submit_bind(addr("0.0.0.0:3001")), addr("0.0.0.0:3002"));
        assert_eq!(default_submit_bind(addr("127.0.0.1:3001")), addr("127.0.0.1:3002"));
        assert_eq!(default_submit_bind(addr("[::]:4000")), addr("[::]:3002"));
        assert_eq!(default_submit_bind(addr("192.168.1.20:3001")), addr("192.168.1.20:3002"));
    }

    /// Codex #123 finding 5: overrides may carry credentials or private paths.
    #[test]
    fn log_origin_keeps_only_scheme_host_and_port() {
        assert_eq!(log_origin("https://user:dummy-pw@family.example:8443/private/x?k=v#f"), "https://family.example:8443");
        assert_eq!(log_origin("http://192.168.1.20:3002"), "http://192.168.1.20:3002");
        assert_eq!(log_origin("http://[fd00::20]:3002/submit"), "http://[fd00::20]:3002");
        assert_eq!(log_origin("family.example/abc?x=1"), "family.example");
        assert_eq!(log_origin("https://a@b@c.example/"), "https://c.example");
        assert_eq!(log_origin(""), "(none)");
    }
}
