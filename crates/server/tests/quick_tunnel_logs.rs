//! #133 round 1 (Codex B): cloudflared's own log lines never log a room code
//! or an invite token, at any level. Its own test binary: tracing's
//! per-thread default subscriber can miss events while other tests run
//! concurrently in the same process.

#[path = "support/rig.rs"]
mod rig;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use rewind_rumble_server::tunnel::TunnelState;

use rig::*;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Captured;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// Round 1 (Codex B): cloudflared's own log lines can carry request URLs; at
/// any level, including `trace`, the room code and invite tokens are redacted.
#[tokio::test]
async fn cloudflared_log_lines_never_log_a_room_code_or_invite_token() {
    let logs = Captured::default();
    let subscriber = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(logs.clone()).finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let r = rig("noisy").await;
    let code = r.state.join.code();
    // Round 2 (Codex B2): the fake also logs the live code bare, outside any query.
    std::fs::write(r.home.join("fake-cloudflared.echo"), &code).unwrap();
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    sup.shutdown().await;
    let text = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(text.contains("/play?room="), "the noisy lines were logged (redacted): {text}");
    assert!(text.contains("/test?token=<redacted> status=403"), "the encoded token line was logged, redacted: {text}");
    assert!(text.contains("origin said: room <room code> is open"), "the bare-code line was logged, masked: {text}");
    for secret in ["SECRETROOM42", "SECRETINVITE9", "46IXTURE", "IXTURE", code.as_str()] {
        assert!(!text.contains(secret), "{secret} in the log:\n{text}");
    }
}

