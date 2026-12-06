//! #133 test double for `cloudflared tunnel --config <file> --metrics <addr> --url <target>`.
//!
//! Reads its plan from `fake-cloudflared.plan` in its working directory or,
//! when the supervisor runs it in a fresh per-run directory, in that
//! directory's parent (the test's tunnel root): comma-separated modes, one per
//! launch (the last repeats). Each launch writes `fake-cloudflared-<n>.json`
//! next to the plan (pid, args, environment, working directory, the
//! `--config` file's contents).
//!
//! Every launch opens a local "edge" proxy on `127.0.0.1:<P>` that forwards
//! to `--url` with Cloudflare's headers, and names itself
//! `rr-fake-<n>-p<P>.trycloudflare.com` so tests can route the self-probe.
//!
//! Modes:
//! * `ok`: `/quicktunnel` + `/ready` 200, URL in the log, runs until killed.
//! * `ok-for-<ms>`: like `ok`, then exits 1 after `<ms>`.
//! * `unready`: URL known, `/ready` stays 503.
//! * `die`: prints the URL (no metrics), exits 1 after 100 ms.
//! * `stderr`: no `/quicktunnel` (older cloudflared); URL only in the log.
//! * `leaky`: the "edge" passes `/api/health` through but answers 200 to
//!   everything else (a GM-port mix-up), so the self-probe must refuse to
//!   publish.
//! * `noisy`: like `ok`, and logs request lines carrying a room code and an
//!   invite token (`SECRETROOM42`, `SECRETINVITE9`), which must never reach
//!   the server's log. It also logs a percent-encoded token
//!   (`/test?token=%46IXTURE`) and, when the test wrote the live room code to
//!   `fake-cloudflared.echo` next to the plan, that code bare (outside any
//!   query string).
//! * `edge-down-after-<ms>`: like `ok`, then the edge answers 530
//!   (`error code: 1033`) to everything while `/ready` stays 200.
//! * `gm-503-<n>`: like `ok`, but the first `<n>` `/api/gm/*` requests through
//!   the edge get 503 (a starting edge), then requests pass through.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let metrics = flag("--metrics").expect("--metrics");
    let target = flag("--url").expect("--url");
    let target_addr = target.strip_prefix("http://").expect("an http:// target").trim_end_matches('/').to_string();
    let config = flag("--config").map(|p| std::fs::read_to_string(&p).unwrap_or_else(|e| format!("<unreadable {p}: {e}>")));

    let cwd = std::env::current_dir().unwrap();
    let root: PathBuf = if cwd.join("fake-cloudflared.plan").exists() { cwd.clone() } else { cwd.parent().map(PathBuf::from).unwrap_or_else(|| cwd.clone()) };
    let plan = std::fs::read_to_string(root.join("fake-cloudflared.plan")).unwrap_or_else(|_| "ok".into());
    let modes: Vec<String> = plan.split(',').map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
    let count_file = root.join("fake-cloudflared.count");
    let n: usize = std::fs::read_to_string(&count_file).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    std::fs::write(&count_file, (n + 1).to_string()).unwrap();
    let mode = modes.get(n).or(modes.last()).cloned().unwrap_or_else(|| "ok".into());

    let edge = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = format!("rr-fake-{n}-p{}.trycloudflare.com", edge.local_addr().unwrap().port());

    let env: serde_json::Map<String, serde_json::Value> = std::env::vars().map(|(k, v)| (k, v.into())).collect();
    let record = serde_json::json!({
        "pid": std::process::id(),
        "args": args[1..],
        "env": env,
        "cwd": cwd.to_string_lossy(),
        "config": config,
        "mode": mode,
        "host": host,
        "metrics": metrics,
    });
    // Written whole, then renamed into place: the test rig polls for these
    // records and must never read a half-written one.
    let tmp = root.join(format!("fake-cloudflared-{n}.json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serde_json::to_vec_pretty(&record).unwrap()).unwrap();
    std::fs::rename(&tmp, root.join(format!("fake-cloudflared-{n}.json"))).unwrap();

    let leaky = mode == "leaky";
    let edge_down_at = mode.strip_prefix("edge-down-after-").and_then(|ms| ms.parse::<u64>().ok()).map(|ms| Instant::now() + Duration::from_millis(ms));
    let gm_503_left = Arc::new(AtomicUsize::new(mode.strip_prefix("gm-503-").and_then(|k| k.parse().ok()).unwrap_or(0)));
    std::thread::spawn(move || {
        for conn in edge.incoming().flatten() {
            let target = target_addr.clone();
            let gm_503_left = gm_503_left.clone();
            std::thread::spawn(move || {
                let Ok(req) = read_request(&conn) else { return };
                let _ = if edge_down_at.is_some_and(|at| Instant::now() >= at) {
                    answer(conn, 530, "error code: 1033")
                } else if req.path.starts_with("/api/gm/") && gm_503_left.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |k| k.checked_sub(1)).is_ok() {
                    answer(conn, 503, "edge starting")
                } else if leaky && req.path != "/api/health" {
                    answer(conn, 200, "{\"mode\":\"submit-only\"}")
                } else {
                    forward(conn, &req, &target)
                };
            });
        }
    });

    let unready = mode == "unready";
    let quicktunnel = mode != "stderr";
    // `die` never gets as far as serving metrics: it is never ready.
    let metrics_listener = TcpListener::bind(if mode == "die" { "127.0.0.1:0" } else { &metrics }).expect("metrics address");
    let host_for_metrics = host.clone();
    std::thread::spawn(move || {
        for conn in metrics_listener.incoming().flatten() {
            let path = read_request(&conn).map(|r| r.path).unwrap_or_default();
            let _ = match path.as_str() {
                "/quicktunnel" if quicktunnel => answer(conn, 200, &format!("{{\"hostname\":\"{host_for_metrics}\"}}")),
                "/ready" if unready => answer(conn, 503, "{\"status\":503,\"readyConnections\":0}"),
                "/ready" => answer(conn, 200, "{\"status\":200,\"readyConnections\":4}"),
                _ => answer(conn, 404, "404 page not found"),
            };
        }
    });

    eprintln!("2026-12-05T10:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...");
    eprintln!("2026-12-05T10:00:01Z INF +--------------------------------------------------------------------------------------------+");
    eprintln!("2026-12-05T10:00:01Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |");
    eprintln!("2026-12-05T10:00:01Z INF |  https://{host}  |");
    if mode == "noisy" {
        eprintln!("2026-12-05T10:00:02Z DBG GET https://{host}/play?room=SECRETROOM42 status=200 originService=http://127.0.0.1");
        eprintln!("2026-12-05T10:00:02Z ERR error=\"Unable to reach the origin service\" path=/submit?invite=SECRETINVITE9&x=1 cfRay=fake");
        eprintln!("2026-12-05T10:00:02Z DBG GET /test?token=%46IXTURE status=403");
        if let Ok(code) = std::fs::read_to_string(root.join("fake-cloudflared.echo")) {
            eprintln!("2026-12-05T10:00:02Z DBG origin said: room {} is open", code.trim());
        }
    }

    let life = match mode.as_str() {
        "die" => Some(100),
        m => m.strip_prefix("ok-for-").and_then(|ms| ms.parse::<u64>().ok()),
    };
    match life {
        Some(ms) => {
            std::thread::sleep(Duration::from_millis(ms));
            eprintln!("2026-12-05T10:00:09Z ERR fake cloudflared exiting on plan");
            std::process::exit(1);
        }
        None => loop {
            std::thread::sleep(Duration::from_secs(3600));
        },
    }
}

struct Request {
    line: String,
    path: String,
    /// Every header but `connection` and `host`, as received.
    headers: String,
}

/// Reads the whole request head (request line + headers up to the blank
/// line), so no unread bytes are left when the socket closes: closing with
/// unread data makes Windows send a TCP RST, which a client may see as a
/// reset instead of the answer.
fn read_request(conn: &TcpStream) -> std::io::Result<Request> {
    conn.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut reader = BufReader::new(conn);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
    let mut headers = String::new();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        let lower = h.to_ascii_lowercase();
        if !lower.starts_with("connection:") && !lower.starts_with("host:") {
            headers.push_str(&h);
        }
    }
    Ok(Request { line, path, headers })
}

/// Writes the answer, then closes gracefully: half-close, and drain whatever
/// the client still sends until it closes too (no RST on Windows).
fn finish(mut conn: TcpStream, bytes: &[u8]) -> std::io::Result<()> {
    conn.write_all(bytes)?;
    conn.flush()?;
    let _ = conn.shutdown(Shutdown::Write);
    let _ = conn.set_read_timeout(Some(Duration::from_secs(2)));
    let mut sink = [0u8; 1024];
    while matches!(conn.read(&mut sink), Ok(n) if n > 0) {}
    Ok(())
}

fn answer(conn: TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let head = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
    finish(conn, head.as_bytes())
}

/// Like Cloudflare's edge: forwards one request to the target with the
/// headers the GM guard looks for, then streams the answer back.
fn forward(conn: TcpStream, req: &Request, target: &str) -> std::io::Result<()> {
    let mut upstream = TcpStream::connect(target)?;
    write!(
        upstream,
        "{}{}host: {target}\r\ncf-connecting-ip: 198.51.100.7\r\nx-forwarded-for: 198.51.100.7\r\ncf-ray: fake-ray\r\nx-forwarded-proto: https\r\nconnection: close\r\n\r\n",
        req.line, req.headers
    )?;
    let mut answer = Vec::new();
    upstream.read_to_end(&mut answer)?;
    finish(conn, &answer)
}
