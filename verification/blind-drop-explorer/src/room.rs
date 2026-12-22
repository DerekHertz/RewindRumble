//! Phase 2 live room (`crates/server/src/lobby.rs`).
//!
//! **GG (room routes)**: on the GM listener `/api/room/info`, `/ws/room` and
//! `/ws/gm` (DER-84: and `/ws/host`, carrying a valid host token) are refused for every tunnel / proxy / public context (403 on the
//! canonical path; any spelling must stop at 403/404), with or without a join
//! code. On the guest (submit) listener (#131) `/ws/gm` is never mounted
//! (404, even with the right code); `/api/room/info` and `/ws/room` refuse a
//! missing or wrong join code (403 canonical) and, with the RIGHT code, reach
//! their handlers (200 roster / 426 socket) without changing state or ever
//! returning an invite token. Requests carry WebSocket upgrade headers, so a
//! request that reached a socket handler would answer 426/101 instead.
//!
//! **RM (seat ownership)**: bounded-exhaustive op sequences on the real lobby
//! engine (`lobby::register`, `room_message`, `gm_message`, `disconnect` — the
//! exact functions the socket tasks call). Every engine op mutates room state
//! inside ONE lobby-lock critical section (the store lock is taken before and
//! released), so every concurrent execution is equivalent to some sequential
//! order of those sections, and enumerating orders covers the races. In
//! particular `Close(c)` before `Join(c)` is the "socket dropped while its
//! join was waiting for the lock" interleaving, and any op by a connection
//! after it was superseded or kicked is a frame it had already sent when the
//! revoke happened: the model says it is refused (no re-claim, no leave).
//!
//! #131: c0 is a LAN socket (GM listener); c1 and c2 came in on the guest
//! listener. Every join presents the same phone's device key, except a
//! "stranger" join (another phone's key). RM6: a guest-listener socket takes a
//! seat another socket holds only with the holder's device key (else
//! `seat_taken`, nothing changes); a LAN socket keeps master's newest-claimant
//! rule. RM7: rotating the join code tells every guest-listener socket why,
//! closes it and vacates its seat, and a socket admitted under the old code
//! that connects afterwards is refused (`lobby::connect`).

use axum::http::{HeaderValue, Method};
use rewind_rumble_server::lobby::{
    self, Channel, GmClientMessage, Listener, LobbyState, Outbound, RoomClientMessage, RoomServerMessage, ERROR_SEAT_TAKEN,
    KICK_REASON_CODE_ROTATED, KICK_REASON_GM, KICK_REASON_RECLAIMED,
};
use rewind_rumble_server::AppState;
use serde_json::json;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::explore::Violation;
use crate::guard::{build, contexts, snapshot, variants, with_host_cookie, with_room, BodyKind, Ctx};
use crate::world::{send, Baseline, Who, World};

/// `{member}` / `{item}`: member A's id and baseline media item (see [`concrete`]).
pub const ROOM_ROUTES: [&str; 7] = ["/api/room/scrapbook", "/api/room/info", "/ws/room", "/ws/gm", "/ws/host", "/api/room/selfie/{member}", "/api/room/media/{item}/file"];
/// Routes only the GM listener serves (DER-84: the paired host remote too;
/// DER-86: the room selfie and shown-media files).
const GM_ONLY: [&str; 5] = ["/api/room/scrapbook", "/ws/gm", "/ws/host", "/api/room/selfie/{member}", "/api/room/media/{item}/file"];
/// The room's file routes (answer with the file, not a socket handler).
const FILES: [&str; 2] = ["/api/room/selfie/{member}", "/api/room/media/{item}/file"];

/// A [`ROOM_ROUTES`] entry with member A's real id and media item filled in,
/// so a refusal is the guard and not a missing file.
fn concrete(route: &str, world: &World) -> String {
    route.replace("{member}", &world.fx(Who::A).id).replace("{item}", &world.fx(Who::A).media_id)
}

fn with_upgrade(mut req: axum::http::Request<axum::body::Body>) -> axum::http::Request<axum::body::Body> {
    let h = req.headers_mut();
    h.insert("upgrade", HeaderValue::from_static("websocket"));
    h.insert("connection", HeaderValue::from_static("Upgrade"));
    h.insert("sec-websocket-version", HeaderValue::from_static("13"));
    h.insert("sec-websocket-key", HeaderValue::from_static("dGhlIHNhbXBsZSBub25jZQ=="));
    req
}

async fn fingerprint(world: &World) -> String {
    let room = serde_json::to_string(&lobby::snapshot(&world.state).await).unwrap();
    let own = lobby::ownership(&world.state).await;
    format!("{}|{room}|{:?}|{:?}", snapshot(world).await, own.seats, own.conns)
}

/// Which join code a guest-room request carries.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Code {
    None,
    Wrong,
    Right,
}

/// Returns (requests sent, violations, self-check failures).
pub fn run_guard(base: &Baseline) -> (usize, Vec<Violation>, Vec<String>) {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let world = World::new(base, crate::world::limits(base.quota));
        let photo_id = {
            use rewind_rumble_server::model::{AssignedAct, MediaKind, SubmissionStatus};
            let mut store = world.state.store.lock().await;
            let photo = &mut store.media[0];
            photo.kind = MediaKind::Photo;
            photo.status = SubmissionStatus::Approved;
            photo.assigned_act = AssignedAct::Scrapbook;
            photo.id.clone()
        };
        let secrets: Vec<String> = Who::BOTH.iter().map(|w| world.fx(*w).token.clone()).collect();
        let a_name = world.state.store.lock().await.member(&world.fx(Who::A).id).unwrap().name.clone();
        let mut self_fail = Vec::new();

        // Controls: from this computer the room info works (and never carries a
        // token) and the socket handlers are reached (426: no real connection
        // to upgrade under oneshot). Without this, "refused" could mean "absent".
        let local = Ctx { name: "gm/local", gm_listener: true, peer: "127.0.0.1:41000", headers: vec![("host", "localhost:3001")] };
        for route in ROOM_ROUTES {
            let path = &concrete(route, &world);
            let req = with_upgrade(build(&Method::GET, path, &BodyKind::None, &local).unwrap());
            let (s, body) = send(world.gm.clone(), req).await;
            let text = String::from_utf8_lossy(&body);
            let leaked = secrets.iter().any(|t| text.contains(t.as_str()));
            if leaked {
                self_fail.push(format!("GET {path} from localhost returned an invite token"));
            }
            if path == "/api/room/info" {
                if s != 200 || !text.contains(&a_name) {
                    self_fail.push(format!("control GET {path} from localhost returned {s}; expected 200 with the roster"));
                }
            } else if path == "/api/room/scrapbook" {
                let list: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let present = list["photos"].as_array().is_some_and(|items| items.iter().any(|p| p["id"] == photo_id));
                if s != 200 || !present || text.contains("memberId") || text.contains("memberName") {
                    self_fail.push(format!("control GET {path} expected a photo list without member fields, got {s}"));
                }
            } else if FILES.contains(&route) {
                if s != 200 || body.is_empty() {
                    self_fail.push(format!("control GET {path} from localhost returned {s}; expected 200 with the file"));
                }
            } else if s == 403 || s == 404 || (200..300).contains(&s) {
                self_fail.push(format!("control GET {path} from localhost returned {s}; expected the socket handler (426)"));
            }
        }

        // Control (#131): with the right code the guest listener really serves
        // the room (roster from /api/room/info, the socket handler on /ws/room),
        // so "refused without a code" below is the guard, not an absent route.
        let guest = Ctx { name: "submit/cloudflared", gm_listener: false, peer: "127.0.0.1:41000", headers: vec![("host", "family.trycloudflare.com"), ("cf-connecting-ip", "203.0.113.9")] };
        let code = world.state.join.code();
        for path in ["/api/room/info", "/ws/room"] {
            let req = with_upgrade(build(&Method::GET, &with_room(path, &code), &BodyKind::None, &guest).unwrap());
            let (s, body) = send(world.submit.clone(), req).await;
            let text = String::from_utf8_lossy(&body);
            let ok = if path == "/api/room/info" { s == 200 && text.contains(&a_name) } else { s == 426 };
            if !ok || secrets.iter().any(|t| text.contains(t.as_str())) {
                self_fail.push(format!("control GET {path}?room=<code> on the guest listener returned {s}; expected the handler (roster 200 / socket 426) and no invite token"));
            }
        }

        let mut before = fingerprint(&world).await;
        let mut sent = 0;
        let mut out = Vec::new();
        let right = world.state.join.code();
        let wrong = if right.starts_with('0') { "11111111" } else { "00000000" };
        for ctx in contexts() {
            for route in ROOM_ROUTES {
                let path = concrete(route, &world);
                let path = path.as_str();
                for m in [Method::GET, Method::HEAD] {
                    for spelling in variants(path, &world.fx(Who::A).token) {
                        for code in [Code::None, Code::Wrong, Code::Right] {
                            let uri = match code {
                                Code::None => spelling.clone(),
                                Code::Wrong => with_room(&spelling, wrong),
                                Code::Right => with_room(&spelling, &right),
                            };
                            let Some(req) = build(&m, &uri, &BodyKind::None, &ctx) else { continue };
                            let router = if ctx.gm_listener { world.gm.clone() } else { world.submit.clone() };
                            // DER-84: and a VALID host-remote token on every request.
                            let (s, resp) = send(router, with_upgrade(with_host_cookie(req, &world))).await;
                            sent += 1;
                            let after = fingerprint(&world).await;
                            let text = String::from_utf8_lossy(&resp);
                            let canonical = spelling == path;
                            // The one case the room is meant to answer: the guest
                            // listener, a phone route, the right code, the real path.
                            let admitted = !ctx.gm_listener && code == Code::Right && !GM_ONLY.contains(&route);
                            let mut why = Vec::new();
                            if after != before {
                                why.push("changed room or store state".to_string());
                            }
                            if secrets.iter().any(|t| text.contains(t.as_str())) {
                                why.push("returned an invite token".into());
                            } else if !admitted && text.contains(&a_name) {
                                why.push("returned room/roster data".into());
                            }
                            if admitted {
                                let want = if path == "/api/room/info" { 200 } else { 426 };
                                if canonical && m == Method::GET && s != want {
                                    why.push(format!("the right join code did not reach the handler (status {s}, expected {want})"));
                                }
                            } else if s != 403 && s != 404 {
                                why.push(format!("reached a handler (status {s}, expected 403/404)"));
                            }
                            if canonical && ctx.gm_listener && s != 403 {
                                why.push(format!("guard did not refuse the canonical path (status {s}, expected 403)"));
                            }
                            if !ctx.gm_listener && GM_ONLY.contains(&route) && s != 404 {
                                why.push(format!("{path} mounted on the guest listener (status {s}, expected 404)"));
                            }
                            if !ctx.gm_listener && !GM_ONLY.contains(&route) && canonical && code != Code::Right && s != 403 {
                                why.push(format!("no/wrong join code was not refused (status {s}, expected 403)"));
                            }
                            if !why.is_empty() {
                                out.push(Violation {
                                    key: format!("GG|{}|GET {route} code:{code:?}", ctx.name),
                                    detail: format!(
                                        "{m} {uri} via {} (peer {}, headers {:?}) -> {s}: {}",
                                        if ctx.gm_listener { "GM listener" } else { "guest (submit) listener" },
                                        ctx.peer,
                                        ctx.headers,
                                        why.join(", ")
                                    ),
                                });
                                before = after;
                            }
                        }
                    }
                }
            }
        }
        (sent, out, self_fail)
    })
}

// ---------------------------------------------------------------------------
// RM: seat ownership under every op order
// ---------------------------------------------------------------------------

const CONNS: usize = 3;
/// c0 came in on the GM listener (LAN); c1 and c2 on the guest listener.
const LISTENER: [Listener; CONNS] = [Listener::Gm, Listener::Guest, Listener::Guest];
/// The phone every ordinary join comes from (one device reloading or
/// reconnecting), and another family member's phone. The engine compares
/// keys, not listeners, so c0 (LAN) and c1/c2 (guest) may share PHONE; in a
/// browser the key lives in per-origin storage.
const PHONE: &str = "phone-key-alice-000001";
const STRANGER: &str = "phone-key-other-000002";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Seat {
    A,
    B,
    Guest,
}

#[derive(Clone, Copy, Debug)]
pub enum ROp {
    JoinA(usize),
    JoinB(usize),
    Guest(usize),
    Leave(usize),
    Close(usize),
    KickA,
    /// #131: join-seat Alice from another phone (a different device key).
    StealA(usize),
    /// #131: the GM rotates the room join code.
    Rotate,
    /// #131: a guest socket admitted under the join code that was current when
    /// the scenario started connects now (then closes again).
    LateConnect,
}

impl ROp {
    pub fn alphabet() -> Vec<ROp> {
        let mut v: Vec<ROp> = (0..CONNS).map(ROp::JoinA).collect();
        v.push(ROp::JoinB(1));
        v.push(ROp::Guest(2));
        v.push(ROp::Leave(0));
        v.extend((0..CONNS).map(ROp::Close));
        v.push(ROp::KickA);
        v.push(ROp::StealA(0));
        v.push(ROp::StealA(2));
        v.push(ROp::Rotate);
        v.push(ROp::LateConnect);
        v
    }
    fn kind(self) -> &'static str {
        match self {
            ROp::JoinA(_) | ROp::JoinB(_) => "join-seat",
            ROp::Guest(_) => "join-guest",
            ROp::Leave(_) => "leave-seat",
            ROp::Close(_) => "disconnect",
            ROp::KickA => "kick-player",
            ROp::StealA(_) => "join-seat-other-phone",
            ROp::Rotate => "rotate-join-code",
            ROp::LateConnect => "late-connect",
        }
    }
    fn describe(self) -> String {
        match self {
            ROp::JoinA(c) => format!("socket c{c} /ws/room join-seat Alice   (lobby::room_message JoinSeat)"),
            ROp::JoinB(c) => format!("socket c{c} /ws/room join-seat Bob     (lobby::room_message JoinSeat)"),
            ROp::Guest(c) => format!("socket c{c} /ws/room join-guest        (lobby::room_message JoinGuest)"),
            ROp::Leave(c) => format!("socket c{c} /ws/room leave-seat        (lobby::room_message LeaveSeat)"),
            ROp::Close(c) => format!("socket c{c} closes                     (lobby::disconnect)"),
            ROp::KickA => "GM /ws/gm kick-player Alice           (lobby::gm_message KickPlayer)".into(),
            ROp::StealA(c) => format!("socket c{c} join-seat Alice from ANOTHER phone's device key (lobby::room_message JoinSeat)"),
            ROp::Rotate => "GM rotates the room join code         (lobby::rotate_join_code)".into(),
            ROp::LateConnect => "a guest socket admitted under the scenario's first join code connects (lobby::connect)".into(),
        }
    }
}

/// What the spec says must hold, tracked independently of the engine.
#[derive(Default)]
struct Model {
    // Only disconnects retain a guest. Leave, switching seats and rotation vacate immediately.
    held_guests: usize,
    live: [bool; CONNS],
    seat: [Option<Seat>; CONNS],
    /// The device key each roster seat was last claimed with (A, B).
    key: [Option<&'static str>; 2],
    /// `seat_taken` errors each conn must have been sent since the last check.
    expect_taken: [bool; CONNS],
    /// The join code was rotated since the scenario started.
    rotated: bool,
    /// Kick reasons each conn must have been sent since the last check.
    expect_kick: [Option<&'static str>; CONNS],
    expect_assigned: [bool; CONNS],
}

impl Model {
    fn owner(&self, s: Seat) -> Option<usize> {
        (0..CONNS).find(|&i| self.seat[i] == Some(s))
    }
    fn claim(&mut self, c: usize, s: Seat, key: &'static str) {
        if !self.live[c] {
            return;
        }
        if s != Seat::Guest {
            let k = if s == Seat::A { 0 } else { 1 };
            if let Some(o) = self.owner(s).filter(|&o| o != c) {
                // RM6: a guest-listener socket needs the holder's device key.
                if LISTENER[c] == Listener::Guest && self.key[k] != Some(key) {
                    self.expect_taken[c] = true;
                    return;
                }
                // Superseded: told why, closed and revoked at once.
                self.seat[o] = None;
                self.live[o] = false;
                self.expect_kick[o] = Some(KICK_REASON_RECLAIMED);
            }
        }
        if s != Seat::Guest {
            self.key[if s == Seat::A { 0 } else { 1 }] = Some(key);
        }
        self.seat[c] = Some(s);
        self.expect_assigned[c] = true;
    }
    fn apply(&mut self, op: ROp) {
        match op {
            ROp::JoinA(c) => self.claim(c, Seat::A, PHONE),
            ROp::JoinB(c) => self.claim(c, Seat::B, PHONE),
            ROp::StealA(c) => self.claim(c, Seat::A, STRANGER),
            ROp::Guest(c) => self.claim(c, Seat::Guest, PHONE),
            ROp::Leave(c) => {
                if self.live[c] {
                    self.seat[c] = None;
                }
            }
            ROp::Close(c) => {
                if self.seat[c] == Some(Seat::Guest) {
                    self.held_guests += 1;
                }
                self.live[c] = false;
                self.seat[c] = None;
            }
            ROp::KickA => {
                if let Some(o) = self.owner(Seat::A) {
                    self.seat[o] = None;
                    self.live[o] = false;
                    self.expect_kick[o] = Some(KICK_REASON_GM);
                }
            }
            ROp::Rotate => {
                self.rotated = true;
                for c in 0..CONNS {
                    if LISTENER[c] == Listener::Guest && self.live[c] {
                        self.seat[c] = None;
                        self.live[c] = false;
                        self.expect_kick[c] = Some(KICK_REASON_CODE_ROTATED);
                    }
                }
            }
            // Checked in `exec` (it either never joins or leaves at once).
            ROp::LateConnect => {}
        }
    }
}

struct Run {
    ids: [u64; CONNS],
    rx: Vec<Option<UnboundedReceiver<Outbound>>>,
    gm: u64,
    a: String,
    b: String,
    /// The join-code generation the scenario started under.
    epoch0: u64,
    /// RM7 failures found while executing an op (checked with the rest).
    late: Vec<String>,
}

fn join(member_id: &str, key: &str) -> RoomClientMessage {
    RoomClientMessage::JoinSeat { member_id: member_id.to_string(), device_key: Some(key.to_string()) }
}

async fn exec(state: &AppState, r: &mut Run, op: ROp, rotated: bool) {
    match op {
        ROp::JoinA(c) => lobby::room_message(state, r.ids[c], join(&r.a, PHONE)).await,
        ROp::JoinB(c) => lobby::room_message(state, r.ids[c], join(&r.b, PHONE)).await,
        ROp::StealA(c) => lobby::room_message(state, r.ids[c], join(&r.a, STRANGER)).await,
        ROp::Rotate => {
            lobby::rotate_join_code(state).await;
        }
        ROp::LateConnect => match lobby::connect(state, Channel::Room, Some(r.epoch0)).await {
            Some((id, _rx, _)) => {
                if rotated {
                    r.late.push(format!("a socket admitted under a rotated-out join code joined the room as conn {id}"));
                }
                lobby::disconnect(state, id).await;
            }
            None if !rotated => r.late.push("a socket admitted under the current join code was refused".into()),
            None => {}
        },
        ROp::Guest(c) => {
            lobby::room_message(state, r.ids[c], RoomClientMessage::JoinGuest { name: format!("Guest{c}"), body_color: None, hat: None, member_id: None, device_key: None }).await
        }
        ROp::Leave(c) => lobby::room_message(state, r.ids[c], RoomClientMessage::LeaveSeat).await,
        ROp::Close(c) => {
            lobby::disconnect(state, r.ids[c]).await;
            // The socket task is gone, and so is its queue.
            r.rx[c] = None;
        }
        ROp::KickA => {
            // The GM's kick as tapped now: the room as it is and whoever holds A.
            let snap = lobby::snapshot(state).await;
            let occupant = snap.players.iter().find(|p| p.member_id == r.a).map_or(0, |p| p.occupant);
            lobby::gm_message(state, r.gm, GmClientMessage::KickPlayer { member_id: r.a.clone(), occupant, expect_version: snap.room_version }).await
        }
    }
}

async fn check(state: &AppState, r: &mut Run, m: &mut Model) -> Vec<(&'static str, String)> {
    let mut v: Vec<(&'static str, String)> = r.late.drain(..).map(|d| ("RM7", d)).collect();
    let own = lobby::ownership(state).await;
    let conn_of = |id: u64| r.ids.iter().position(|x| *x == id);

    // RM1: seat <-> connection ownership is a bijection over live connections.
    for (seat, owner) in &own.seats {
        if let Some(o) = owner {
            let back = own.conns.iter().find(|(c, _)| c == o).map(|(_, s)| s.clone());
            if back != Some(Some(seat.clone())) {
                v.push(("RM1", format!("seat {seat} is owned by conn {o}, which is {} (conn says {back:?})", if back.is_none() { "gone" } else { "not pointing back" })));
            }
        }
    }
    for (c, seat) in &own.conns {
        if let Some(s) = seat {
            let owner = own.seats.iter().find(|(id, _)| id == s).and_then(|(_, o)| *o);
            if owner != Some(*c) {
                v.push(("RM1", format!("conn {c} claims seat {s}, but the seat's active_conn_id is {owner:?} (duplicate or stale owner)")));
            }
        }
    }
    // RM2: the newest legitimate claimant owns each roster seat; nobody lost a
    // seat to someone else's disconnect.
    for (s, id) in [(Seat::A, &r.a), (Seat::B, &r.b)] {
        let actual = own.seats.iter().find(|(x, _)| x == id).and_then(|(_, o)| *o).and_then(conn_of);
        let expected = m.owner(s);
        if actual != expected {
            v.push(("RM2", format!("seat {s:?} owner is {} but should be {}", fmt_conn(actual), fmt_conn(expected))));
        }
    }
    let guest_seats = own.seats.iter().filter(|(id, _)| id.starts_with("guest-")).count();
    let expected_guests = m.seat.iter().filter(|s| **s == Some(Seat::Guest)).count();
    let held = own.seats.iter().filter(|(id, owner)| id.starts_with("guest-") && owner.is_none()).count();
    if held != m.held_guests || guest_seats != expected_guests + m.held_guests {
        v.push(("RM2", format!("{guest_seats} guest seats ({held} held), expected {expected_guests} connected plus {} held", m.held_guests)));
    }
    // RM3: live connections are exactly the ones whose socket is still open.
    let live: Vec<usize> = own.conns.iter().filter_map(|(c, _)| conn_of(*c)).collect();
    let expected_live: Vec<usize> = (0..CONNS).filter(|&i| m.live[i]).collect();
    if live != expected_live {
        v.push(("RM3", format!("live connections {live:?}, expected {expected_live:?}")));
    }
    // RM4: superseded / kicked sockets are told why and closed; nobody else is.
    for i in 0..CONNS {
        let Some(rx) = r.rx[i].as_mut() else {
            m.expect_kick[i] = None;
            m.expect_assigned[i] = false;
            m.expect_taken[i] = false;
            continue;
        };
        let mut kicked = None;
        let mut closed = false;
        let mut assigned = false;
        let mut taken = false;
        while let Ok(o) = rx.try_recv() {
            match o {
                Outbound::Msg(RoomServerMessage::Kicked { reason }) => kicked = Some(reason),
                Outbound::Msg(RoomServerMessage::SeatAssigned { .. }) => assigned = true,
                Outbound::Msg(RoomServerMessage::Error { code, .. }) if code == ERROR_SEAT_TAKEN => taken = true,
                Outbound::Msg(RoomServerMessage::Error { code, message, .. }) => v.push(("RM4", format!("c{i} got error {code}: {message}"))),
                Outbound::Msg(_) => {}
                Outbound::Close => closed = true,
            }
        }
        // RM6: refused exactly when another phone asked for a held seat over
        // the guest listener.
        if std::mem::take(&mut m.expect_taken[i]) != taken {
            v.push(("RM6", format!("c{i} ({:?} listener) seat_taken sent: {taken}, expected the opposite", LISTENER[i])));
        }
        match m.expect_kick[i].take() {
            Some(reason) if kicked.as_deref() != Some(reason) || !closed => {
                v.push(("RM4", format!("c{i} should have been sent kicked({reason:?}) + close; got kicked {kicked:?}, close {closed}")));
            }
            None if kicked.is_some() || closed => v.push(("RM4", format!("c{i} was kicked ({kicked:?}) without cause"))),
            _ => {}
        }
        if std::mem::take(&mut m.expect_assigned[i]) != assigned {
            v.push(("RM4", format!("c{i} seat-assigned sent: {assigned}, expected the opposite")));
        }
    }
    // RM5: the snapshot TVs render agrees with ownership.
    let snap = lobby::snapshot(state).await;
    for (s, id) in [(Seat::A, &r.a), (Seat::B, &r.b)] {
        let shown = snap.players.iter().find(|p| &p.member_id == id).is_some_and(|p| p.connected);
        let shown_choice = snap.roster_choices.iter().find(|p| &p.member_id == id).is_some_and(|p| p.connected);
        let expected = m.owner(s).is_some();
        if shown != expected || shown_choice != expected {
            v.push(("RM5", format!("snapshot shows seat {s:?} connected={shown}/{shown_choice}, expected {expected}")));
        }
    }
    let shown_guests = snap.players.iter().filter(|p| p.is_guest && p.connected).count();
    if shown_guests != expected_guests {
        v.push(("RM5", format!("snapshot shows {shown_guests} connected guest(s), expected {expected_guests}")));
    }
    v
}

fn fmt_conn(c: Option<usize>) -> String {
    c.map_or("nobody".into(), |c| format!("c{c}"))
}

/// Registers c0 (GM listener), c1, c2 (guest listener) and a GM socket.
async fn open_run(world: &World) -> (Run, UnboundedReceiver<Outbound>) {
    let state = &world.state;
    let mut ids = [0; CONNS];
    let mut rx = Vec::new();
    for (i, id) in ids.iter_mut().enumerate() {
        let (c, r) = lobby::register_on(state, Channel::Room, LISTENER[i]).await;
        *id = c;
        rx.push(Some(r));
    }
    let (gm, gm_rx) = lobby::register(state, Channel::Gm).await;
    let run = Run { ids, rx, gm, a: world.fx(Who::A).id.clone(), b: world.fx(Who::B).id.clone(), epoch0: state.join.epoch(), late: Vec::new() };
    (run, gm_rx)
}

/// One fresh scenario on `world` (room state reset, store untouched).
async fn scenario(world: &World, ops: &[ROp]) -> Option<(Violation, Vec<String>)> {
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::default().with_manual_clock(0);
    let (mut run, _gm_rx) = open_run(world).await;
    let mut model = Model { live: [true; CONNS], ..Default::default() };
    let mut trace = Vec::new();
    for (n, op) in ops.iter().enumerate() {
        trace.push(format!("{}. {}", n + 1, op.describe()));
        exec(state, &mut run, *op, model.rotated).await;
        model.apply(*op);
        if let Some((prop, detail)) = check(state, &mut run, &mut model).await.into_iter().next() {
            return Some((Violation { key: format!("{prop}|{}|-", op.kind()), detail }, trace));
        }
    }
    // Final step: every remaining socket closes; the room must end empty of
    // live seats (no seat survives with a dead owner).
    for i in 0..CONNS {
        if model.live[i] {
            trace.push(format!("{}. {} [teardown]", trace.len() + 1, ROp::Close(i).describe()));
            exec(state, &mut run, ROp::Close(i), model.rotated).await;
            model.apply(ROp::Close(i));
            if let Some((prop, detail)) = check(state, &mut run, &mut model).await.into_iter().next() {
                return Some((Violation { key: format!("{prop}|disconnect@teardown|-"), detail }, trace));
            }
        }
    }
    if model.held_guests > 0 {
        let grace = rewind_rumble_server::show::SEAT_GRACE_MS as u64;
        for (ms, held) in [(grace - 1, model.held_guests), (1, 0)] {
            lobby::advance_clock(state, ms).await;
            model.held_guests = held;
            trace.push(format!("advance {ms} ms (expect {held} held guests)"));
            if let Some((prop, detail)) = check(state, &mut run, &mut model).await.into_iter().next() {
                return Some((Violation { key: format!("{prop}|guest-grace|-"), detail }, trace));
            }
        }
    }
    None
}

/// Every sequence of exactly `depth` ops (prefixes are checked step by step).
pub fn sequences(depth: usize) -> usize {
    ROp::alphabet().len().pow(depth as u32)
}

fn decode(mut i: usize, depth: usize) -> Vec<ROp> {
    let a = ROp::alphabet();
    let mut ops = Vec::with_capacity(depth);
    for _ in 0..depth {
        ops.push(a[i % a.len()]);
        i /= a.len();
    }
    ops
}

pub struct RoomFound {
    pub idx: usize,
    pub violation: Violation,
    pub trace: Vec<String>,
}

/// Returns (scenarios, findings, self-check failures).
pub fn run_ownership(base: &Baseline, depth: usize, threads: usize) -> (usize, Vec<RoomFound>, Vec<String>) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    let total = sequences(depth);
    let next = AtomicUsize::new(0);
    let found: Mutex<Vec<RoomFound>> = Mutex::new(Vec::new());
    let self_fail: Mutex<Vec<String>> = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for t in 0..threads.max(1) {
            let (next, found, self_fail) = (&next, &found, &self_fail);
            s.spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                rt.block_on(async {
                    let world = World::new(base, crate::world::limits(base.quota));
                    if t == 0 {
                        if let Some(e) = self_check(&world).await {
                            self_fail.lock().unwrap().push(e);
                        }
                    }
                    loop {
                        let i = next.fetch_add(1, Ordering::SeqCst);
                        if i >= total {
                            break;
                        }
                        if let Some((violation, trace)) = scenario(&world, &decode(i, depth)).await {
                            found.lock().unwrap().push(RoomFound { idx: i, violation, trace });
                        }
                    }
                });
            });
        }
    });
    (total, found.into_inner().unwrap(), self_fail.into_inner().unwrap())
}

/// Positive controls: (1) the headline race (reclaim, then the OLD socket
/// closes) runs clean; (2) the checker is not vacuous: when the engine seats
/// c1 but the model is told nobody owns the seat, RM2 must fire.
async fn self_check(world: &World) -> Option<String> {
    let ops = [ROp::JoinA(0), ROp::JoinA(1), ROp::Close(0)];
    if let Some((v, _)) = scenario(world, &ops).await {
        return Some(format!("reclaim-then-old-socket-closes control failed: {} {}", v.key, v.detail));
    }
    // #131 controls: the same phone moves LAN -> guest and back; another phone
    // is refused on the guest listener but wins on the LAN; a rotation closes
    // the guest phones and turns an old-code socket away.
    for ops in [
        &[ROp::JoinA(0), ROp::JoinA(1), ROp::JoinA(2), ROp::JoinA(0)][..],
        &[ROp::JoinA(1), ROp::StealA(2), ROp::StealA(0), ROp::JoinA(2)][..],
        &[ROp::JoinA(1), ROp::Guest(2), ROp::Rotate, ROp::LateConnect, ROp::JoinA(0)][..],
    ] {
        if let Some((v, _)) = scenario(world, ops).await {
            return Some(format!("#131 control {ops:?} failed: {} {}", v.key, v.detail));
        }
    }
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::default();
    let (mut run, _gm_rx) = open_run(world).await;
    let mut model = Model { live: [true; CONNS], ..Default::default() };
    exec(state, &mut run, ROp::JoinA(1), false).await; // model deliberately not updated
    let v = check(state, &mut run, &mut model).await;
    if !v.iter().any(|(p, _)| *p == "RM2") || !v.iter().any(|(p, _)| *p == "RM5") {
        return Some(format!("checker missed a seat owned behind the model's back (got {v:?})"));
    }
    let snap = serde_json::to_value(lobby::snapshot(state).await).unwrap();
    let shown = snap["players"].as_array().and_then(|p| p.iter().find(|p| p["memberId"] == json!(world.fx(Who::A).id)).cloned());
    if shown.is_none_or(|p| p["connected"] != true) {
        return Some("control: a joined seat is not shown as connected in the snapshot".into());
    }
    // RM6/RM7 are not vacuous: a guest phone's steal the model wrongly allows,
    // and an old-code socket the model wrongly thinks is current, must fire.
    *state.lobby.state.lock().await = LobbyState::default();
    let (mut run, _gm_rx) = open_run(world).await;
    let mut model = Model { live: [true; CONNS], ..Default::default() };
    exec(state, &mut run, ROp::JoinA(1), false).await;
    model.apply(ROp::JoinA(1));
    let _ = check(state, &mut run, &mut model).await;
    exec(state, &mut run, ROp::StealA(2), false).await; // model deliberately not updated
    if !check(state, &mut run, &mut model).await.iter().any(|(p, _)| *p == "RM6") {
        return Some("checker missed a seat_taken refusal the model did not expect (RM6)".into());
    }
    exec(state, &mut run, ROp::Rotate, false).await;
    exec(state, &mut run, ROp::LateConnect, false).await; // claims "not rotated": a refusal must be reported
    if !check(state, &mut run, &mut model).await.iter().any(|(p, _)| *p == "RM7") {
        return Some("checker missed an old-code socket refusal the model did not expect (RM7)".into());
    }
    None
}
