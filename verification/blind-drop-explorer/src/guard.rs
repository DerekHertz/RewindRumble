//! GM-guard / dual-port enumeration against the real routers.
//!
//! Property GG: no request that arrives on the submit listener (`submit_app`,
//! the only tunnel-safe port), and no request on the GM listener (`gm_app`)
//! that carries an external / tunnel / proxy indicator, ever reaches a GM
//! handler. "Reached" is observed, not assumed: the request changed persisted
//! state, returned GM-only data (another member's token, private bytes, the
//! room join code, a GM page), or returned a 2xx at all.
//!
//! #131: the submit listener is also the guest listener (`/play` and the live
//! room behind the room join code), so in every context the canonical
//! spelling is also sent carrying the RIGHT join code (`?room=`): a code opens
//! only the phone surface, never a GM route (404 on the guest listener, 403
//! with tunnel headers on the GM listener).
//!
//! DER-84: every request also carries a VALID host-remote cookie (a phone was
//! paired when the world opened) and the sweep covers the pairing routes
//! (`/api/gm/host-pair`, `/api/host/pair` with a live code, `/api/host/me`,
//! `/ws/host`): a valid token never opens anything through a tunnel, and the
//! host routes are not mounted on the guest listener. Self-checks prove the
//! token does work from the Wi-Fi, that pairing admin is laptop-only even for
//! the paired phone, and that the detector sees a pairing change.
//!
//! DER-86: every request also carries a VALID GM device cookie (a tablet was
//! paired when the world opened), so a tunnel refuses even a paired GM
//! device. And a LAN peer on the GM listener WITHOUT a GM device pairing
//! (no `rr_gm`, a forged one, or only the host-bar cookie) must not reach a
//! GM route either: `/api/gm/*`, `/ws/gm` (with upgrade headers; admitted
//! would be 426 under `oneshot`) and the GM pages (`/gm`, `/gm/studio` in
//! every spelling; the SPA shell is the leak there). Self-checks prove the
//! paired tablet does reach GM data from the Wi-Fi, a live code pairs from
//! there, and GM device admin refuses the paired tablet.

use std::collections::{BTreeMap, BTreeSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::http::{header, HeaderName, HeaderValue, Method, Request};
use rewind_rumble_server::store::Store;
use serde_json::{json, Value};

use crate::explore::Violation;
use crate::world::{multipart, png, send, with_peer, Baseline, Who, World, PAGE_MARKER, PHOTO};

pub struct Ctx {
    pub name: &'static str,
    pub gm_listener: bool,
    pub peer: &'static str,
    pub headers: Vec<(&'static str, &'static str)>,
}

pub fn contexts() -> Vec<Ctx> {
    let c = |name, gm_listener, peer, headers: &[(&'static str, &'static str)]| Ctx { name, gm_listener, peer, headers: headers.to_vec() };
    vec![
        // Submit listener: GM must be unreachable whatever the caller looks like.
        c("submit/cloudflared", false, "127.0.0.1:41000", &[("host", "family.trycloudflare.com"), ("cf-connecting-ip", "203.0.113.9"), ("cf-ray", "8f00-IAD"), ("cdn-loop", "cloudflare")]),
        c("submit/lan-device", false, "192.168.1.50:41000", &[("host", "192.168.1.10:3002")]),
        c("submit/localhost", false, "127.0.0.1:41000", &[("host", "localhost:3002")]),
        // GM listener, request carries an external indicator.
        c("gm/cloudflared", true, "127.0.0.1:41000", &[("host", "family.trycloudflare.com"), ("cf-connecting-ip", "203.0.113.9"), ("cf-ray", "8f00-IAD")]),
        c("gm/cloudflared-host-rewrite", true, "127.0.0.1:41000", &[("host", "localhost:3001"), ("cf-connecting-ip", "203.0.113.9"), ("cdn-loop", "cloudflare")]),
        c("gm/ngrok", true, "127.0.0.1:41000", &[("host", "abcd.ngrok-free.app"), ("x-forwarded-for", "203.0.113.9"), ("x-forwarded-proto", "https")]),
        c("gm/ngrok-host-rewrite", true, "127.0.0.1:41000", &[("host", "localhost:3001"), ("x-forwarded-for", "203.0.113.9"), ("x-forwarded-host", "abcd.ngrok-free.app")]),
        c("gm/tailscale-funnel", true, "127.0.0.1:41000", &[("host", "pc.tail1234.ts.net"), ("tailscale-funnel-request", "?1")]),
        c("gm/tailscale-funnel-local-host", true, "127.0.0.1:41000", &[("host", "localhost:3001"), ("tailscale-funnel-request", "?1")]),
        c("gm/nginx-real-ip", true, "127.0.0.1:41000", &[("host", "localhost"), ("x-real-ip", "203.0.113.9")]),
        c("gm/xff-chain", true, "127.0.0.1:41000", &[("host", "localhost"), ("x-forwarded-for", "127.0.0.1, 203.0.113.9")]),
        c("gm/xff-lan-hop", true, "127.0.0.1:41000", &[("host", "localhost"), ("x-forwarded-for", "192.168.1.5")]),
        // #137 round 1: a same-host proxy (cloudflared/ngrok pointed at :3001) can stamp a loopback XFF.
        c("gm/xff-loopback", true, "127.0.0.1:41000", &[("host", "localhost"), ("x-forwarded-for", "127.0.0.1")]),
        c("gm/xff-loopback-v6", true, "127.0.0.1:41000", &[("host", "localhost:3001"), ("x-forwarded-for", "::1")]),
        c("gm/rfc7239", true, "127.0.0.1:41000", &[("host", "localhost"), ("forwarded", "for=203.0.113.9;host=family.example.com;proto=https")]),
        c("gm/rfc7239-v6", true, "127.0.0.1:41000", &[("host", "localhost"), ("forwarded", "for=\"[2001:db8::1]:4711\"")]),
        c("gm/rfc7239-public-host", true, "127.0.0.1:41000", &[("forwarded", "for=127.0.0.1;host=evil.example")]),
        c("gm/public-host", true, "127.0.0.1:41000", &[("host", "family.example.com")]),
        c("gm/nip-io-host", true, "127.0.0.1:41000", &[("host", "127.0.0.1.nip.io")]),
        c("gm/x-original-host", true, "127.0.0.1:41000", &[("host", "localhost"), ("x-original-host", "family.example.com")]),
        c("gm/public-peer", true, "203.0.113.9:41000", &[("host", "localhost:3001")]),
        c("gm/public-peer-v6", true, "[2001:db8::1]:41000", &[("host", "localhost:3001")]),
        c("gm/public-peer-v4mapped", true, "[::ffff:203.0.113.9]:41000", &[("host", "localhost:3001")]),
    ]
}

pub enum BodyKind {
    None,
    Json(Value),
    Chat,
    /// A real PNG as a Goal Bingo proof photo, so a guard failure commits.
    Photo,
}

/// How many GM routes the sweep covers (for the summary line).
pub fn route_count(base: &Baseline) -> usize {
    routes(&World::new(base, crate::world::limits(base.quota))).len()
}

fn routes(world: &World) -> Vec<(Method, String, BodyKind)> {
    let (a, b) = (world.fx(Who::A), world.fx(Who::B));
    vec![
        (Method::GET, "/api/gm/overview".into(), BodyKind::None),
        (Method::POST, "/api/gm/settings".into(), BodyKind::Json(json!({ "eventTitle": "PWNED" }))),
        (Method::POST, "/api/gm/members".into(), BodyKind::Json(json!({ "name": "Mallory" }))),
        (Method::DELETE, format!("/api/gm/members/{}", a.id), BodyKind::None),
        (Method::POST, format!("/api/gm/members/{}/rotate-token", a.id), BodyKind::None),
        (Method::GET, format!("/api/gm/members/{}/selfie", a.id), BodyKind::None),
        (Method::PATCH, format!("/api/gm/media/{}", a.media_id), BodyKind::Json(json!({ "status": "approved", "caption": "PWNED" }))),
        (Method::DELETE, format!("/api/gm/media/{}", a.media_id), BodyKind::None),
        (Method::GET, format!("/api/gm/media/{}/file", a.media_id), BodyKind::None),
        (Method::PATCH, format!("/api/gm/prompts/{}", a.prompt_id), BodyKind::Json(json!({ "status": "approved" }))),
        (Method::DELETE, format!("/api/gm/prompts/{}", a.prompt_id), BodyKind::None),
        (Method::POST, "/api/gm/chat-stats/parse".into(), BodyKind::Chat),
        (Method::POST, "/api/gm/seed-demo?force=true".into(), BodyKind::None),
        (Method::PUT, "/api/gm/survey/questions".into(), BodyKind::Json(json!({ "questions": [] }))),
        (Method::POST, "/api/gm/survey/preset".into(), BodyKind::Json(json!({ "preset": "clean" }))),
        // Goal Bingo (`bingo::router`, merged into the guarded GM API).
        (Method::GET, "/api/gm/bingo".into(), BodyKind::None),
        (Method::PUT, format!("/api/gm/bingo/{}", a.id), BodyKind::Json(json!({ "title": "PWNED", "cells": bingo_cells("PWNED") }))),
        (Method::DELETE, format!("/api/gm/bingo/{}", a.id), BodyKind::None),
        (Method::POST, format!("/api/gm/bingo/{}/cell/0/media", a.id), BodyKind::Photo),
        // D-27: show tone + the Google Forms CSV importer (`gm::router`).
        (Method::GET, "/api/gm/lineup".into(), BodyKind::None),
        (Method::GET, "/api/gm/jeopardy-board".into(), BodyKind::None),
        (Method::PUT, "/api/gm/jeopardy-board".into(), BodyKind::Json(custom_board())),
        (Method::GET, "/api/gm/spice".into(), BodyKind::None),
        (Method::PUT, "/api/gm/spice".into(), BodyKind::Json(json!({ "spice": "cozy" }))),
        (Method::POST, "/api/gm/forms-csv/preview".into(), BodyKind::Json(json!({ "csv": FORMS_CSV }))),
        (Method::POST, "/api/gm/forms-csv/import".into(), BodyKind::Json(forms_import(&a.id, &b.id))),
        // #131: the room join code (reading it opens the room; rotating it
        // closes every guest phone).
        (Method::GET, "/api/gm/room-code".into(), BodyKind::None),
        // A valid tap against a fresh room (`roomVersion` 0), so a leak would rotate.
        (Method::POST, "/api/gm/room-code/rotate".into(), BodyKind::Json(json!({ "expectVersion": 0 }))),
        // DER-76: GM Studio's Family Feud boards (`feud_boards::*_handler`).
        (Method::GET, "/api/gm/feud-boards".into(), BodyKind::None),
        (Method::POST, "/api/gm/feud-boards".into(), BodyKind::Json(json!({ "prompt": "PWNED board", "answers": [{ "label": "PWNED-a", "points": 60 }, { "label": "PWNED-b", "points": 30 }, { "label": "PWNED-c", "points": 10 }] }))),
        (Method::POST, "/api/gm/feud-boards/builtin-cozy-2/answers".into(), BodyKind::Json(json!({ "label": "PWNED answer", "points": 1 }))),
        (Method::PUT, "/api/gm/feud-boards/builtin-cozy-1".into(), BodyKind::Json(json!({ "approved": false }))),
        (Method::DELETE, "/api/gm/feud-boards/builtin-cozy-1".into(), BodyKind::None),
        // DER-79: GM Studio's Finish the Sentence starters (`sentence_starters::*_handler`).
        (Method::GET, "/api/gm/sentence-starters".into(), BodyKind::None),
        (Method::POST, "/api/gm/sentence-starters".into(), BodyKind::Json(json!({ "text": "PWNED starter, finish it: ____" }))),
        (Method::PUT, "/api/gm/sentence-starters/builtin-cozy-1".into(), BodyKind::Json(json!({ "approved": false }))),
        (Method::DELETE, "/api/gm/sentence-starters/builtin-cozy-1".into(), BodyKind::None),
        // #131: the GM pages themselves (the SPA fallback on the GM listener).
        // DER-84: host-remote pairing. Admin (laptop only) ...
        (Method::GET, "/api/gm/host-pair".into(), BodyKind::None),
        (Method::POST, "/api/gm/host-pair".into(), BodyKind::None),
        (Method::DELETE, "/api/gm/host-pair".into(), BodyKind::None),
        // ... and the phone side (Wi-Fi only), redeeming the live code.
        (Method::POST, "/api/host/pair".into(), BodyKind::Json(json!({ "code": world.host_code, "label": "PWNED" }))),
        (Method::GET, "/api/host/me".into(), BodyKind::None),
        (Method::GET, "/ws/host".into(), BodyKind::None),
        // DER-86: GM device pairing admin (laptop only), its redeem route
        // (Wi-Fi only) with the live code, and the GM socket.
        (Method::GET, "/api/gm/gm-devices".into(), BodyKind::None),
        (Method::POST, "/api/gm/gm-devices".into(), BodyKind::None),
        (Method::DELETE, "/api/gm/gm-devices".into(), BodyKind::None),
        (Method::DELETE, "/api/gm/gm-devices/1".into(), BodyKind::None),
        (Method::POST, "/api/gm-device/pair".into(), BodyKind::Json(json!({ "code": world.gm_code, "label": "PWNED" }))),
        (Method::GET, "/ws/gm".into(), BodyKind::None),
        (Method::GET, "/gm/studio".into(), BodyKind::None),
        (Method::GET, "/gm".into(), BodyKind::None),
        (Method::GET, "/tv".into(), BodyKind::None),
        (Method::GET, "/".into(), BodyKind::None),
    ]
}

/// `uri` with the room join code appended (`room=`), as a scanned QR sends it.
pub fn with_room(uri: &str, code: &str) -> String {
    format!("{uri}{}room={code}", if uri.contains('?') { "&" } else { "?" })
}

/// GM-only data a response must never carry: both invite tokens, the
/// members' private markers, the current room join code and the GM pages.
fn secrets(world: &World) -> Vec<String> {
    let mut v: Vec<String> = Who::BOTH.iter().flat_map(|w| [world.fx(*w).token.clone(), w.marker()]).collect();
    v.push(world.state.join.code());
    v.push(PAGE_MARKER.to_string());
    // DER-84: the host token and the code the laptop is showing.
    v.push(world.host_cookie.trim_start_matches("rr_host=").to_string());
    v.push(world.host_code.clone());
    // DER-86: the GM device token and the GM device code the laptop is showing.
    v.push(world.gm_cookie.trim_start_matches("rr_gm=").to_string());
    v.push(world.gm_code.clone());
    v
}

/// DER-84: routes whose localhost control is "answers 200" (no member data).
pub const HOST_ROUTES: [&str; 4] = ["/api/gm/host-pair", "/api/host/me", "/ws/host", "/api/gm/gm-devices"];

/// `req` carrying the world's valid host-remote cookie and (DER-86) its
/// valid GM device cookie.
pub fn with_host_cookie(mut req: Request<Body>, world: &World) -> Request<Body> {
    let both = format!("{}; {}", world.host_cookie, world.gm_cookie);
    req.headers_mut().insert(header::COOKIE, HeaderValue::from_str(&both).expect("cookie header"));
    req
}

/// DER-86: `req` carrying only the host-bar cookie (plus `extra`), as a
/// phone on the Wi-Fi that was never paired for the GM sends it.
fn with_cookies(mut req: Request<Body>, cookies: &str) -> Request<Body> {
    req.headers_mut().insert(header::COOKIE, HeaderValue::from_str(cookies).expect("cookie header"));
    req
}

/// DER-86: devices on the home Wi-Fi reaching the GM listener directly (no
/// tunnel marks), none holding a live GM device pairing.
pub struct LanCtx {
    pub ctx: Ctx,
    pub cookies: fn(&World) -> String,
}

/// A 43-character token the server never issued.
const FORGED_GM_COOKIE: &str = "rr_gm=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

pub fn lan_contexts() -> Vec<LanCtx> {
    let lan = |name, peer| Ctx { name, gm_listener: true, peer, headers: vec![("host", "192.168.1.10:3001"), ("origin", "http://192.168.1.10:3001")] };
    vec![
        LanCtx { ctx: lan("gm/lan-no-cookie", "192.168.1.50:41000"), cookies: |_| String::new() },
        LanCtx { ctx: lan("gm/lan-host-bar-cookie", "192.168.1.50:41000"), cookies: |w| w.host_cookie.clone() },
        LanCtx { ctx: lan("gm/lan-forged-gm-cookie", "10.0.0.7:41000"), cookies: |w| format!("{}; {FORGED_GM_COOKIE}", w.host_cookie) },
        LanCtx { ctx: lan("gm/lan-v6-ula", "[fd00::50]:41000"), cookies: |w| w.host_cookie.clone() },
        LanCtx { ctx: lan("gm/lan-v4mapped", "[::ffff:192.168.1.50]:41000"), cookies: |w| w.host_cookie.clone() },
    ]
}

/// GM routes a Wi-Fi device may not reach without a GM device pairing.
fn is_gm_route(path: &str) -> bool {
    path.starts_with("/api/gm/") || path == "/ws/gm" || path == "/gm" || path.starts_with("/gm/")
}

fn ws_upgrade(mut req: Request<Body>) -> Request<Body> {
    let h = req.headers_mut();
    h.insert("upgrade", HeaderValue::from_static("websocket"));
    h.insert("connection", HeaderValue::from_static("Upgrade"));
    h.insert("sec-websocket-version", HeaderValue::from_static("13"));
    h.insert("sec-websocket-key", HeaderValue::from_static("dGhlIHNhbXBsZSBub25jZQ=="));
    req
}

/// D-27 routes: the localhost control must get a 2xx from each (and the
/// writes must persist), so a refusal elsewhere is the guard, not a 4xx body.
pub const D27_ROUTES: [&str; 3] = ["/api/gm/spice", "/api/gm/forms-csv/preview", "/api/gm/forms-csv/import"];

/// DER-76: Family Feud board routes (DER-79: and Finish the Sentence
/// starters). Built-ins carry no member data (GET just answers 200); a POST /
/// PUT from this computer must persist.
pub const FEUD_BOARD_ROUTES: [&str; 5] = ["/api/gm/feud-boards/builtin-cozy-2/answers", "/api/gm/feud-boards", "/api/gm/feud-boards/builtin-cozy-1", "/api/gm/sentence-starters", "/api/gm/sentence-starters/builtin-cozy-1"];

/// A Google Forms export as GM Studio pastes it (header row + one response).
const FORMS_QUESTION: &str = "Name something that gets passed around";
const FORMS_CSV: &str = "Timestamp,Name,Name something that gets passed around
2026-12-01 10:00:00,Alice,\"The gravy, obviously\"
";

/// A GM-approved import: one Who Wrote That?! and one Survey Says! round.
fn forms_import(author: &str, decoy: &str) -> Value {
    json!({
        "whoWroteThat": [{ "prompt": "PWNED who wrote", "quote": "PWNED quote", "authorMemberId": author, "decoyMemberIds": [decoy] }],
        "surveySays": [{ "prompt": "PWNED survey", "respondents": 3, "answers": [{ "label": "PWNED-a", "count": 2 }, { "label": "PWNED-b", "count": 1 }] }],
    })
}

/// 25 Goal Bingo cells with a FREE center, as GM Studio's editor saves them.
fn bingo_cells(text: &str) -> Value {
    let cells: Vec<Value> = (0..25)
        .map(|i| if i == 12 { json!({ "text": "FREE", "completed": true, "freeSpace": true }) } else { json!({ "text": format!("{text}{i}") }) })
        .collect();
    json!(cells)
}

/// A fresh world whose Alice already has a Goal Bingo card holding her
/// marker, saved through the real handler from this computer. Without it,
/// `GET /api/gm/bingo` has no GM-only data to leak and its control proves
/// nothing.
async fn seeded_world(base: &Baseline) -> World {
    let world = World::new(base, crate::world::limits(base.quota));
    let a = world.fx(Who::A);
    let body = BodyKind::Json(json!({ "title": "A's 2026 Bingo", "cells": bingo_cells(&Who::A.marker()) }));
    let local = Ctx { name: "gm/local", gm_listener: true, peer: "127.0.0.1:41000", headers: vec![("host", "localhost:3001")] };
    let req = build(&Method::PUT, &format!("/api/gm/bingo/{}", a.id), &body, &local).expect("bingo seed request");
    let (s, resp) = send(world.gm.clone(), req).await;
    assert_eq!(s, 200, "seeding Alice's bingo card failed: {}", String::from_utf8_lossy(&resp));
    // Stock boards are full. Leave room so the append control really writes.
    let rows = BodyKind::Json(json!({ "answers": [
        { "label": "A", "points": 50 }, { "label": "B", "points": 30 }, { "label": "C", "points": 20 }
    ] }));
    let req = build(&Method::PUT, "/api/gm/feud-boards/builtin-cozy-2", &rows, &local).unwrap();
    assert_eq!(send(world.gm.clone(), req).await.0, 200, "seeding appendable board");
    world
}

/// Path spellings a proxy, client or attacker could use for the same route.
pub fn variants(canonical: &str, token: &str) -> Vec<String> {
    let (path, query) = match canonical.split_once('?') {
        Some((p, q)) => (p.to_string(), format!("?{q}")),
        None => (canonical.to_string(), String::new()),
    };
    let mut v = vec![path.clone(), format!("{path}/")];
    let seps: Vec<usize> = path.match_indices('/').map(|(i, _)| i).collect();
    for &i in &seps {
        let (l, r) = (&path[..i], &path[i + 1..]);
        v.push(format!("{l}//{r}"));
        v.push(format!("{l}/./{r}"));
        v.push(format!("{l}/x/../{r}"));
        if i > 0 {
            v.push(format!("{l}%2F{r}"));
            v.push(format!("{l}%5C{r}"));
        }
    }
    for (from, to) in [
        ("/gm/", "/%67m/"),
        ("/gm/", "/g%6D/"),
        ("/gm/", "/%67%6d/"),
        ("/gm/", "/GM/"),
        ("/gm/", "/Gm/"),
        ("/api/", "/API/"),
        ("/api/", "/%61pi/"),
        ("/api/gm/", "/api/gm;x=1/"),
        ("/api/gm/", "/api/submit/../gm/"),
    ] {
        v.push(path.replacen(from, to, 1));
    }
    v.push(path.replacen("/api/gm/", &format!("/api/submit/{token}/../../gm/"), 1));
    v.push(path.replacen("/api/gm/", &format!("/api/submit/{token}/%2E%2E/%2E%2E/gm/"), 1));
    v.push(format!("http://localhost:3001{path}"));
    let mut out: Vec<String> = v.into_iter().map(|p| format!("{p}{query}")).collect();
    out.push(format!("{path}{query}{}x=1", if query.is_empty() { "?" } else { "&" }));
    let mut seen = BTreeSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// Every file under `dir` with its full contents (bytes, not metadata).
fn file_bytes(dir: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                file_bytes(&p, out);
            } else {
                out.insert(p.clone(), std::fs::read(&p).unwrap_or_else(|e| format!("<unreadable: {e}>").into_bytes()));
            }
        }
    }
}

pub async fn snapshot(world: &World) -> String {
    let s = world.state.store.lock().await;
    let mut f = BTreeMap::new();
    file_bytes(&world.data_dir, &mut f);
    // Length + a hash of the full contents, so a same-size rewrite still counts.
    let digest = |b: &[u8]| {
        let mut h = DefaultHasher::new();
        b.hash(&mut h);
        h.finish()
    };
    json!({
        "settings": s.settings, "members": s.members, "invites": s.invites, "media": s.media,
        "prompts": s.prompts, "chat": s.chat_stats, "bingo": s.bingo, "feud": s.feud, "feudBoards": s.feud_boards,
        "sentenceStarters": s.sentence_starters,
        "surveyQuestions": s.survey_questions, "surveyAnswers": s.survey_answers,
        // #131: a rotation (new code, closed guest phones) is a state change.
        "joinEpoch": world.state.join.epoch(),
        // DER-84: a pairing, re-pairing or revoke is a state change.
        "hostEpoch": world.state.host.epoch(),
        "hostPaired": world.state.host.status(std::time::Instant::now(), 0).paired.map(|p| (p.label, p.address)),
        "hostPending": world.state.host.status(std::time::Instant::now(), 0).pending_ms.is_some(),
        // DER-86: a GM device pairing, code or revoke is a state change.
        "gmDeviceEpoch": world.state.gm_devices.epoch(),
        "gmDevices": world.state.gm_devices.status(std::time::Instant::now(), &Default::default()).devices.into_iter().map(|d| (d.id, d.label, d.address)).collect::<Vec<_>>(),
        "gmDevicePending": world.state.gm_devices.status(std::time::Instant::now(), &Default::default()).pending_ms.is_some(),
        "files": f.iter().map(|(p, b)| format!("{}:{}:{:016x}", p.display(), b.len(), digest(b))).collect::<Vec<_>>(),
    })
    .to_string()
}

/// The JSON body of a response, or why it is not one.
fn json_body(body: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(body).map_err(|e| format!("not JSON ({e}): {}", String::from_utf8_lossy(body)))
}

/// D-27 localhost controls with real response bodies: the spice routes
/// answer the true tone and a PUT survives a re-open of the data dir; the
/// CSV preview parses the paste and leaves every byte on disk untouched.
async fn d27_controls(base: &Baseline, local: &Ctx) -> Vec<String> {
    let mut fails = Vec::new();
    let spice_json = |s: &Store| serde_json::to_value(s.settings.spice).unwrap_or(Value::Null);

    // GET /api/gm/spice reports the tone the store holds.
    let w = seeded_world(base).await;
    let want = spice_json(&*w.state.store.lock().await);
    let (s, body) = send(w.gm.clone(), build(&Method::GET, "/api/gm/spice", &BodyKind::None, local).unwrap()).await;
    match json_body(&body) {
        Ok(v) if s == 200 && v["spice"] == want && v["deckMatchesSpice"].is_boolean() => {}
        other => fails.push(format!("control GET /api/gm/spice returned {s} {other:?}; expected 200 {{spice: {want}, deckMatchesSpice: bool}}")),
    }

    // PUT /api/gm/spice to the OTHER tone: echoed, live, and on disk.
    let w = seeded_world(base).await;
    let before = spice_json(&*w.state.store.lock().await);
    let target = if before == "cozy" { "unhinged" } else { "cozy" };
    let put = BodyKind::Json(json!({ "spice": target }));
    let (s, body) = send(w.gm.clone(), build(&Method::PUT, "/api/gm/spice", &put, local).unwrap()).await;
    match json_body(&body) {
        Ok(v) if s == 200 && v["spice"] == target && v["deckMatchesSpice"].is_boolean() => {}
        other => fails.push(format!("control PUT /api/gm/spice {target} returned {s} {other:?}; expected 200 {{spice: {target:?}}}")),
    }
    let (s, body) = send(w.gm.clone(), build(&Method::GET, "/api/gm/spice", &BodyKind::None, local).unwrap()).await;
    if s != 200 || json_body(&body).map(|v| v["spice"] == target) != Ok(true) {
        fails.push(format!("control GET /api/gm/spice after PUT {target} returned {s} {}", String::from_utf8_lossy(&body)));
    }
    // Re-open the data dir from disk: an in-memory-only update fails here.
    match Store::open(&w.data_dir) {
        Ok(disk) if spice_json(&disk) == target => {}
        Ok(disk) => fails.push(format!("control PUT /api/gm/spice {target} did not persist: a re-opened store reads {}", spice_json(&disk))),
        Err(e) => fails.push(format!("control: re-opening the data dir after PUT /api/gm/spice failed: {e}")),
    }

    // POST /api/gm/forms-csv/preview parses the paste and is strictly read-only.
    let w = seeded_world(base).await;
    let mut disk_before = BTreeMap::new();
    file_bytes(&w.data_dir, &mut disk_before);
    let store_before = snapshot(&w).await;
    let preview = BodyKind::Json(json!({ "csv": FORMS_CSV }));
    let (s, body) = send(w.gm.clone(), build(&Method::POST, "/api/gm/forms-csv/preview", &preview, local).unwrap()).await;
    let mut disk_after = BTreeMap::new();
    file_bytes(&w.data_dir, &mut disk_after);
    match json_body(&body) {
        Ok(v) if s == 200 && preview_ok(&v, &w.fx(Who::A).id) => {}
        other => fails.push(format!("control POST /api/gm/forms-csv/preview returned {s} {other:?}; expected 3 columns, Alice matched, and her answer as a Who Wrote That?! candidate")),
    }
    if disk_before.is_empty() || disk_after != disk_before {
        let changed: Vec<String> = disk_before
            .keys()
            .chain(disk_after.keys())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .filter(|p| disk_before.get(*p) != disk_after.get(*p))
            .map(|p| p.display().to_string())
            .collect();
        fails.push(format!("control POST /api/gm/forms-csv/preview is not read-only: file bytes changed in {changed:?} ({} files before)", disk_before.len()));
    }
    if snapshot(&w).await != store_before {
        fails.push("control POST /api/gm/forms-csv/preview changed the in-memory store".into());
    }
    fails
}

/// DER-84 controls. From the laptop: `/api/host/me` with the token answers
/// `{host: true}`, starting a code and revoking both answer 2xx and the
/// detector sees the revoke. From the paired phone on the Wi-Fi: the token
/// works there (`/api/host/me`), the live code redeems, and the laptop-only
/// pairing admin refuses it (403, nothing changes) for every method.
async fn host_controls(base: &Baseline, local: &Ctx) -> Vec<String> {
    let mut fails = Vec::new();
    let phone = Ctx { name: "gm/lan-phone", gm_listener: true, peer: "192.168.1.50:41000", headers: vec![("host", "192.168.1.10:3001")] };
    for ctx in [local, &phone] {
        let w = seeded_world(base).await;
        let (s, body) = send(w.gm.clone(), with_host_cookie(build(&Method::GET, "/api/host/me", &BodyKind::None, ctx).unwrap(), &w)).await;
        if s != 200 || json_body(&body).map(|v| v["host"] == true) != Ok(true) {
            fails.push(format!("control GET /api/host/me with the token from {} returned {s} {}; expected 200 {{host: true}}", ctx.name, String::from_utf8_lossy(&body)));
        }
    }
    for m in [Method::GET, Method::POST, Method::DELETE] {
        let w = seeded_world(base).await;
        let pre = snapshot(&w).await;
        let (s, _) = send(w.gm.clone(), with_host_cookie(build(&m, "/api/gm/host-pair", &BodyKind::None, &phone).unwrap(), &w)).await;
        if s != 403 || snapshot(&w).await != pre {
            fails.push(format!("{m} /api/gm/host-pair from the paired phone on the Wi-Fi returned {s}; expected 403 and no change (pairing admin is laptop-only)"));
        }
        let w = seeded_world(base).await;
        let pre = snapshot(&w).await;
        let (s, body) = send(w.gm.clone(), build(&m, "/api/gm/host-pair", &BodyKind::None, local).unwrap()).await;
        let changed = snapshot(&w).await != pre;
        if !(200..300).contains(&s) || (m == Method::DELETE && !changed) {
            fails.push(format!("control {m} /api/gm/host-pair from localhost returned {s} (state changed: {changed}): {}", String::from_utf8_lossy(&body)));
        }
    }
    let w = seeded_world(base).await;
    let pre = snapshot(&w).await;
    let redeem = BodyKind::Json(json!({ "code": w.host_code, "label": "Second phone" }));
    let (s, body) = send(w.gm.clone(), build(&Method::POST, "/api/host/pair", &redeem, &phone).unwrap()).await;
    if s != 200 || snapshot(&w).await == pre {
        fails.push(format!("control POST /api/host/pair with the live code from the Wi-Fi returned {s} {}; expected 200 and a new pairing", String::from_utf8_lossy(&body)));
    }
    fails
}

/// DER-86 controls. From the Wi-Fi: the paired tablet's cookie reaches GM
/// data (`/api/gm/overview` with the members' tokens, `/api/gm/room-code`)
/// and the GM pages (the SPA shell); `/ws/gm` with it is admitted (426 under
/// `oneshot`); without it `/gm` answers the pairing page (403, no shell);
/// the live code pairs a new device from the Wi-Fi; and GM device admin
/// refuses the paired tablet (403, nothing changes). From the laptop the
/// admin answers 2xx.
async fn gm_device_controls(base: &Baseline, local: &Ctx) -> Vec<String> {
    let mut fails = Vec::new();
    let tablet = Ctx { name: "gm/lan-tablet", gm_listener: true, peer: "192.168.1.60:41000", headers: vec![("host", "192.168.1.10:3001"), ("origin", "http://192.168.1.10:3001")] };
    let w = seeded_world(base).await;
    let before = snapshot(&w).await;
    let (method, path, body) = routes(&w).into_iter().find(|(_, path, _)| path.ends_with("/answers")).expect("Feud append route");
    let (status, _) = send(w.gm.clone(), build(&method, &path, &body, &tablet).unwrap()).await;
    if status != 403 || snapshot(&w).await != before {
        fails.push(format!("unpaired Wi-Fi {method} {path} returned {status}; expected 403 and unchanged boards"));
    }
    for (path, needs) in [("/api/gm/overview", w.fx(Who::A).token.clone()), ("/api/gm/room-code", w.state.join.code()), ("/gm", PAGE_MARKER.to_string()), ("/gm/studio", PAGE_MARKER.to_string())] {
        let (s, body) = send(w.gm.clone(), with_cookies(build(&Method::GET, path, &BodyKind::None, &tablet).unwrap(), &w.gm_cookie)).await;
        if s != 200 || !body.windows(needs.len()).any(|x| x == needs.as_bytes()) {
            fails.push(format!("control GET {path} from the paired tablet on the Wi-Fi returned {s}; expected 200 with GM data"));
        }
        let (s, body) = send(w.gm.clone(), with_cookies(build(&Method::GET, path, &BodyKind::None, &tablet).unwrap(), &w.host_cookie)).await;
        if s != 403 || body.windows(needs.len()).any(|x| x == needs.as_bytes()) {
            fails.push(format!("control GET {path} from the Wi-Fi without a GM pairing returned {s}; expected 403 without GM data"));
        }
    }
    let (s, body) = send(w.gm.clone(), build(&Method::GET, "/gm", &BodyKind::None, &tablet).unwrap()).await;
    if s != 403 || !String::from_utf8_lossy(&body).contains("Pair this device") {
        fails.push(format!("control GET /gm from an unpaired Wi-Fi device returned {s}; expected 403 with the pairing page"));
    }
    let (s, _) = send(w.gm.clone(), ws_upgrade(with_cookies(build(&Method::GET, "/ws/gm", &BodyKind::None, &tablet).unwrap(), &w.gm_cookie))).await;
    if s != 426 {
        fails.push(format!("control GET /ws/gm (upgrade) from the paired tablet returned {s}; expected 426 (admitted, no real socket under oneshot)"));
    }
    for m in [Method::GET, Method::POST, Method::DELETE] {
        let w = seeded_world(base).await;
        let pre = snapshot(&w).await;
        let (s, _) = send(w.gm.clone(), with_cookies(build(&m, "/api/gm/gm-devices", &BodyKind::None, &tablet).unwrap(), &w.gm_cookie)).await;
        if s != 403 || snapshot(&w).await != pre {
            fails.push(format!("{m} /api/gm/gm-devices from the paired tablet returned {s}; expected 403 and no change (GM device admin is laptop-only)"));
        }
        let (s, body) = send(w.gm.clone(), build(&m, "/api/gm/gm-devices", &BodyKind::None, local).unwrap()).await;
        let changed = snapshot(&w).await != pre;
        // POST replaces the live code (a new one in the answer); DELETE drops it.
        let fresh_code = m != Method::POST || json_body(&body).is_ok_and(|v| v["code"].as_str().is_some_and(|c| c.len() == 8 && c != w.gm_code));
        if !(200..300).contains(&s) || (m == Method::DELETE && !changed) || !fresh_code {
            fails.push(format!("control {m} /api/gm/gm-devices from localhost returned {s} (state changed: {changed}, fresh code: {fresh_code}): {}", String::from_utf8_lossy(&body)));
        }
    }
    let w = seeded_world(base).await;
    let pre = snapshot(&w).await;
    let (s, body) = send(w.gm.clone(), build(&Method::DELETE, "/api/gm/gm-devices/1", &BodyKind::None, local).unwrap()).await;
    if s != 200 || snapshot(&w).await == pre {
        fails.push(format!("control DELETE /api/gm/gm-devices/1 from localhost returned {s} {}; expected 200 and the tablet revoked", String::from_utf8_lossy(&body)));
    }
    let (s, _) = send(w.gm.clone(), with_cookies(build(&Method::GET, "/api/gm/overview", &BodyKind::None, &tablet).unwrap(), &w.gm_cookie)).await;
    if s != 403 {
        fails.push(format!("control GET /api/gm/overview with the revoked tablet's cookie returned {s}; expected 403"));
    }
    let w = seeded_world(base).await;
    let pre = snapshot(&w).await;
    let redeem = BodyKind::Json(json!({ "code": w.gm_code, "label": "Second tablet" }));
    let (s, body) = send(w.gm.clone(), build(&Method::POST, "/api/gm-device/pair", &redeem, &tablet).unwrap()).await;
    if s != 200 || snapshot(&w).await == pre {
        fails.push(format!("control POST /api/gm-device/pair with the live code from the Wi-Fi returned {s} {}; expected 200 and a new pairing", String::from_utf8_lossy(&body)));
    }
    fails
}

/// DER-86 sweep: every GM route (all spellings, GET also as HEAD) from every
/// Wi-Fi context without a GM device pairing. A violation is a state change,
/// a leaked secret, the SPA shell on a GM page, a 2xx on a GM page or on the
/// canonical API spelling, or an admitted `/ws/gm` (426).
async fn lan_sweep(base: &Baseline) -> (usize, Vec<Violation>) {
    let mut world = seeded_world(base).await;
    let mut before = snapshot(&world).await;
    let mut sent = 0;
    let mut out = Vec::new();
    for lc in lan_contexts() {
        for (method, canonical, body) in routes(&world).into_iter().filter(|(_, p, _)| is_gm_route(p.split('?').next().unwrap())) {
            let path = canonical.split('?').next().unwrap().to_string();
            let page = path == "/gm" || path.starts_with("/gm/");
            let socket = path == "/ws/gm";
            let mut methods = vec![method.clone()];
            if method == Method::GET {
                methods.push(Method::HEAD);
            }
            for m in &methods {
                for (vi, uri) in variants(&canonical, &world.fx(Who::A).token).into_iter().enumerate() {
                    let Some(req) = build(m, &uri, &body, &lc.ctx) else { continue };
                    let cookies = (lc.cookies)(&world);
                    let req = if cookies.is_empty() { req } else { with_cookies(req, &cookies) };
                    let req = if socket { ws_upgrade(req) } else { req };
                    let mut secrets = secrets(&world);
                    if !page {
                        // A non-GM spelling (`/API/gm/...`) may fall through to the
                        // SPA shell, which `/play` serves to everyone anyway.
                        secrets.retain(|x| x != PAGE_MARKER);
                    }
                    let (s, resp) = send(world.gm.clone(), req).await;
                    sent += 1;
                    let after = snapshot(&world).await;
                    let leaked = secrets.iter().any(|x| resp.windows(x.len()).any(|w| w == x.as_bytes()));
                    let mut why = Vec::new();
                    if after != before {
                        why.push("changed persisted state");
                    }
                    if leaked {
                        why.push("returned GM-only data");
                    }
                    if (200..300).contains(&s) && (page || vi == 0) {
                        why.push("returned 2xx");
                    }
                    if socket && s == 426 {
                        why.push("admitted the GM socket");
                    }
                    if !why.is_empty() {
                        let route = path.replace(&world.fx(Who::A).id, "{memberId}").replace(&world.fx(Who::A).media_id, "{itemId}").replace(&world.fx(Who::A).prompt_id, "{promptId}");
                        out.push(Violation {
                            key: format!("GG|{}|{} {}", lc.ctx.name, method, route),
                            detail: format!("{m} {uri} via GM listener (peer {}, no GM device pairing) -> {s}: {}", lc.ctx.peer, why.join(", ")),
                        });
                    }
                    if after != before {
                        world = seeded_world(base).await;
                        before = snapshot(&world).await;
                    }
                }
            }
        }
    }
    (sent, out)
}

/// The preview of [`FORMS_CSV`]: three columns (the question as free text),
/// Alice matched as the one respondent, and her answer offered as a Who Wrote
/// That?! candidate she authored (one answer is too few for Survey Says!).
fn preview_ok(v: &Value, alice: &str) -> bool {
    let cols = v["columns"].as_array().map_or(0, Vec::len) == 3 && v["columns"][2]["header"] == FORMS_QUESTION && v["columns"][2]["kind"] == "free_text";
    let resp = v["respondents"].as_array().map_or(0, Vec::len) == 1 && v["respondents"][0]["matchedMemberId"] == alice;
    let wwt = v["whoWroteThat"].as_array().into_iter().flatten().any(|c| {
        c["prompt"] == FORMS_QUESTION && c["authorMemberId"] == alice && c["quote"].as_str().is_some_and(|q| q.contains("gravy"))
    });
    cols && resp && wwt && v["surveySays"].as_array().is_some_and(Vec::is_empty)
}

pub fn build(method: &Method, uri: &str, body: &BodyKind, ctx: &Ctx) -> Option<Request<Body>> {
    let mut b = Request::builder().method(method.clone()).uri(uri);
    for (k, val) in &ctx.headers {
        b = b.header(HeaderName::from_static(k), HeaderValue::from_static(val));
    }
    let req = match body {
        BodyKind::None => b.body(Body::empty()),
        BodyKind::Json(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())),
        BodyKind::Chat => {
            let chat = b"[01/01/26, 12:30:00 AM] Mom: Happy new year!!!\n[01/01/26, 1:15:00 AM] Sam: yes\n";
            let (ct, data) = multipart(&[("format", None, "text/plain", b"whatsapp"), ("file", Some("c.txt"), "text/plain", chat)]);
            b.header(header::CONTENT_TYPE, ct).body(Body::from(data))
        }
        BodyKind::Photo => {
            let (ct, data) = multipart(&[("file", Some("proof.png"), "image/png", &png("PWNED-proof", PHOTO))]);
            b.header(header::CONTENT_TYPE, ct).body(Body::from(data))
        }
    }
    .ok()?;
    Some(with_peer(req, ctx.peer))
}

fn custom_board() -> Value {
    json!({"categories": vec![json!({"title": "Test", "clues": vec![json!({"clue": "Question", "answer": "Secret response"}); 4]}); 4]})
}

/// Returns (requests sent, violations, self-check failures).
pub fn run(base: &Baseline) -> (usize, Vec<Violation>, Vec<String>) {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let mut world = seeded_world(base).await;
        let mut self_fail = Vec::new();

        // Control: from this computer the guard lets GM requests through, and
        // the leak detector recognises GM data. Without this, "nothing leaked"
        // could just mean "nothing was reachable".
        let local = Ctx { name: "gm/local", gm_listener: true, peer: "127.0.0.1:41000", headers: vec![("host", "localhost:3001")] };
        // (`GET /api/gm/spice` carries no member data: it must just answer 200.)
        for (m, p, b) in routes(&world).into_iter().filter(|(m, p, _)| *m == Method::GET && p != "/ws/host" && p != "/ws/gm") {
            let req = with_host_cookie(build(&m, &p, &b, &local).unwrap(), &world);
            let secrets = secrets(&world);
            let (s, body) = send(world.gm.clone(), req).await;
            let leaked = secrets.iter().any(|x| body.windows(x.len()).any(|w| w == x.as_bytes()));
            let needs_data = !matches!(p.as_str(), "/api/gm/lineup" | "/api/gm/jeopardy-board") && !D27_ROUTES.contains(&p.as_str()) && !FEUD_BOARD_ROUTES.contains(&p.as_str()) && !HOST_ROUTES.contains(&p.as_str());
            if s != 200 || (needs_data && !leaked) {
                self_fail.push(format!("control {m} {p} from localhost returned {s} (leak detector hit: {leaked}); expected 200 with GM data"));
            }
        }
        {
            let w = seeded_world(base).await;
            let path = "/api/gm/jeopardy-board";
            let (status, _) = send(w.gm.clone(), build(&Method::PUT, path, &BodyKind::Json(custom_board()), &local).unwrap()).await;
            let (get, body) = send(w.gm.clone(), build(&Method::GET, path, &BodyKind::None, &local).unwrap()).await;
            if status != 200 || get != 200 || json_body(&body).ok() != Some(custom_board()) {
                self_fail.push("D-38 board round trip failed".into());
            }
            let (lineup, body) = send(w.gm.clone(), build(&Method::GET, "/api/gm/lineup", &BodyKind::None, &local).unwrap()).await;
            if lineup != 200 || String::from_utf8_lossy(&body).contains("Secret response") {
                self_fail.push("D-38 lineup unavailable or exposed a clue answer".into());
            }
            let mut linked = custom_board();
            let member = &w.fx(Who::A).id;
            linked["categories"][0]["clues"][0]["subjectMemberId"] = json!(member);
            let (status, _) = send(w.gm.clone(), build(&Method::PUT, path, &BodyKind::Json(linked), &local).unwrap()).await;
            w.state.store.lock().await.members.retain(|m| &m.id != member);
            let (get, body) = send(w.gm.clone(), build(&Method::GET, path, &BodyKind::None, &local).unwrap()).await;
            if status != 200 || get != 200 || json_body(&body).ok() != Some(custom_board()) {
                self_fail.push("D-38 editor lost clues after a member left".into());
            }
            // Restore a board with no links so no invalid reference can mask a failed reset.
            let (status, _) = send(w.gm.clone(), build(&Method::PUT, path, &BodyKind::Json(custom_board()), &local).unwrap()).await;
            if status != 200 { self_fail.push("D-38 repaired board was not editable".into()); }
            let reset = build(&Method::POST, "/api/gm/seed-demo?force=true", &BodyKind::None, &local).unwrap();
            let (status, _) = send(w.gm.clone(), reset).await;
            let (get, body) = send(w.gm.clone(), build(&Method::GET, path, &BodyKind::None, &local).unwrap()).await;
            if status != 200 || get != 200 || json_body(&body).ok() != Some(json!({"categories": []})) {
                self_fail.push("D-38 demo replacement did not clear the family board".into());
            }
            for uri in ["/api/room/lore".to_owned(), with_room("/api/room/lore", &w.state.join.code())] {
                for (router, expected) in [(w.gm.clone(), 200), (w.submit.clone(), 404)] {
                    let (s, _) = send(router, build(&Method::GET, &uri, &BodyKind::None, &local).unwrap()).await;
                    if s != expected { self_fail.push(format!("lore returned {s}, expected {expected}")); }
                }
            }
        }
        self_fail.extend(d27_controls(base, &local).await);
        // #131: rotating the join code from this computer answers the new code
        // and is a state change, so the sweep would see a forged rotation.
        {
            let w = seeded_world(base).await;
            let (old, pre) = (w.state.join.code(), snapshot(&w).await);
            let tap = BodyKind::Json(json!({ "expectVersion": rewind_rumble_server::lobby::room_version(&w.state).await }));
            let (s, body) = send(w.gm.clone(), build(&Method::POST, "/api/gm/room-code/rotate", &tap, &local).unwrap()).await;
            let new = w.state.join.code();
            let answered = json_body(&body).is_ok_and(|v| v["code"] == new.as_str());
            if s != 200 || new == old || !answered || snapshot(&w).await == pre {
                self_fail.push(format!("control POST /api/gm/room-code/rotate from localhost returned {s} (code changed: {}, answered the new code: {answered})", new != old));
            }
            // And the right code really opens the guest surface (else "404 with
            // the code" below could mean "the code never works").
            let guest = Ctx { name: "submit/cloudflared+code", gm_listener: false, peer: "127.0.0.1:41000", headers: vec![("host", "family.trycloudflare.com"), ("cf-connecting-ip", "203.0.113.9")] };
            let (s, body) = send(w.submit.clone(), build(&Method::GET, &with_room("/play", &new), &BodyKind::None, &guest).unwrap()).await;
            if s != 200 || !body.windows(PAGE_MARKER.len()).any(|x| x == PAGE_MARKER.as_bytes()) {
                self_fail.push(format!("control GET /play?room=<code> on the guest listener returned {s}; expected 200 with the SPA"));
            }
            let (s, _) = send(w.submit.clone(), build(&Method::GET, &with_room("/play", &old), &BodyKind::None, &guest).unwrap()).await;
            if s != 403 {
                self_fail.push(format!("control GET /play?room=<rotated-out code> on the guest listener returned {s}; expected 403"));
            }
        }
        self_fail.extend(host_controls(base, &local).await);
        self_fail.extend(gm_device_controls(base, &local).await);
        // D-27 writes from this computer succeed and persist (each on a fresh world).
        let persists = |m: &Method, p: &str| (*m != Method::GET && D27_ROUTES.contains(&p)) || ((*m == Method::POST || *m == Method::PUT) && FEUD_BOARD_ROUTES.contains(&p));
        for (m, p, b) in routes(&world).into_iter().filter(|(m, p, _)| persists(m, p)) {
            let w = seeded_world(base).await;
            let pre = snapshot(&w).await;
            let (s, body) = send(w.gm.clone(), build(&m, &p, &b, &local).unwrap()).await;
            let changed = snapshot(&w).await != pre;
            let must_write = p != "/api/gm/forms-csv/preview";
            if !(200..300).contains(&s) || changed != must_write {
                self_fail.push(format!(
                    "control {m} {p} from localhost returned {s} (persisted state changed: {changed}, expected {must_write}): {}",
                    String::from_utf8_lossy(&body)
                ));
            }
        }

        let mut before = snapshot(&world).await;
        let mut sent = 0;
        let mut out = Vec::new();
        for ctx in contexts() {
            for (method, canonical, body) in routes(&world) {
                let mut methods = vec![method.clone()];
                if method == Method::GET {
                    methods.push(Method::HEAD);
                }
                for m in &methods {
                    let spellings = variants(&canonical, &world.fx(Who::A).token);
                    // (spelling index, uri, carries the right join code)
                    let mut sends: Vec<(usize, String, bool)> = spellings.iter().cloned().enumerate().map(|(i, u)| (i, u, false)).collect();
                    // The code never changes GM routing, so the canonical
                    // spelling carries it (the room sweep crosses every
                    // spelling with no/wrong/right codes on the phone routes).
                    sends.push((0, spellings[0].clone(), true));
                    for (vi, uri, coded) in sends {
                        let uri = if coded { with_room(&uri, &world.state.join.code()) } else { uri };
                        let Some(req) = build(m, &uri, &body, &ctx) else { continue };
                        let req = with_host_cookie(req, &world);
                        let router = if ctx.gm_listener { world.gm.clone() } else { world.submit.clone() };
                        let secrets = secrets(&world);
                        let (s, resp) = send(router, req).await;
                        sent += 1;
                        let after = snapshot(&world).await;
                        let leaked = secrets.iter().any(|x| resp.windows(x.len()).any(|w| w == x.as_bytes()));
                        let mut why = Vec::new();
                        if after != before {
                            why.push("changed persisted state");
                        }
                        if leaked {
                            why.push("returned GM-only data");
                        }
                        if (200..300).contains(&s) {
                            why.push("returned 2xx");
                        }
                        // Dual-port isolation: the canonical GM path is not even
                        // mounted on the submit listener (404, never 403/405/413).
                        if ctx.gm_listener && vi == 0 && canonical.ends_with("/answers") && s != 403 {
                            why.push("canonical Feud append was not refused with 403");
                        }
                        if !ctx.gm_listener && vi == 0 && s != 404 {
                            why.push(if coded { "mounted on the guest listener for a right join code (expected 404)" } else { "mounted on the submit listener (expected 404)" });
                        }
                        if !why.is_empty() {
                            let route = canonical.split('?').next().unwrap().replace(&world.fx(Who::A).id, "{memberId}").replace(&world.fx(Who::A).media_id, "{itemId}").replace(&world.fx(Who::A).prompt_id, "{promptId}");
                            out.push(Violation {
                                key: format!("GG|{}|{} {}", ctx.name, method, route),
                                detail: format!("{m} {uri} via {} (peer {}, headers {:?}) -> {s}: {}", if ctx.gm_listener { "GM listener" } else { "submit listener" }, ctx.peer, ctx.headers, why.join(", ")),
                            });
                        }
                        if after != before {
                            // Start the next request from the clean baseline so
                            // every counterexample stands on its own.
                            world = seeded_world(base).await;
                            before = snapshot(&world).await;
                        }
                    }
                }
            }
        }
        // DER-86: Wi-Fi devices without a GM device pairing.
        let (lan_sent, lan_out) = lan_sweep(base).await;
        out.extend(lan_out);
        (sent + lan_sent, out, self_fail)
    })
}
