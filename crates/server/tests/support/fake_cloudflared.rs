//! #133 test double for `cloudflared tunnel --metrics <addr> --url <target>`.
//!
//! Reads its plan from `fake-cloudflared.plan` in its working directory (the
//! supervisor's private tunnel home): comma-separated modes, one per launch
//! (the last repeats). Each launch writes `fake-cloudflared-<n>.json` there
//! (pid, args, environment, working directory).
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
//! * `leaky`: the "edge" answers 200 to everything (a GM-port mix-up), so the
//!   self-probe must refuse to publish.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let metrics = flag("--metrics").expect("--metrics");
    let target = flag("--url").expect("--url");
    let target_addr = target.strip_prefix("http://").expect("an http:// target").trim_end_matches('/').to_string();

    let cwd = std::env::current_dir().unwrap();
    let plan = std::fs::read_to_string(cwd.join("fake-cloudflared.plan")).unwrap_or_else(|_| "ok".into());
    let modes: Vec<String> = plan.split(',').map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
    let count_file = cwd.join("fake-cloudflared.count");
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
        "mode": mode,
        "host": host,
        "metrics": metrics,
    });
    std::fs::write(cwd.join(format!("fake-cloudflared-{n}.json")), serde_json::to_vec_pretty(&record).unwrap()).unwrap();

    let leaky = mode == "leaky";
    std::thread::spawn(move || {
        for conn in edge.incoming().flatten() {
            let target = target_addr.clone();
            std::thread::spawn(move || {
                let _ = if leaky { answer(conn, 200, "{\"mode\":\"submit-only\"}") } else { forward(conn, &target) };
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
            let path = request_path(&conn);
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

fn request_path(conn: &TcpStream) -> String {
    let mut line = String::new();
    let _ = BufReader::new(conn).read_line(&mut line);
    line.split_whitespace().nth(1).unwrap_or("/").to_string()
}

fn answer(mut conn: TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    write!(conn, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())?;
    conn.flush()
}

/// Like Cloudflare's edge: forwards one request to the target with the
/// headers the GM guard looks for, then streams the answer back.
fn forward(conn: TcpStream, target: &str) -> std::io::Result<()> {
    let mut reader = BufReader::new(conn.try_clone()?);
    let mut request_line = String::new();
    reader.read_line(&mut request_line)?;
    let mut headers = String::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if !lower.starts_with("connection:") && !lower.starts_with("host:") {
            headers.push_str(&line);
        }
    }
    let mut upstream = TcpStream::connect(target)?;
    write!(
        upstream,
        "{request_line}{headers}host: {target}\r\ncf-connecting-ip: 198.51.100.7\r\nx-forwarded-for: 198.51.100.7\r\ncf-ray: fake-ray\r\nx-forwarded-proto: https\r\nconnection: close\r\n\r\n"
    )?;
    let mut answer = Vec::new();
    upstream.read_to_end(&mut answer)?;
    let mut conn = conn;
    conn.write_all(&answer)?;
    conn.flush()
}
