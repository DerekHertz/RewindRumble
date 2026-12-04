//! Phase 2 live room (`crates/server/src/lobby.rs`).
//!
//! **GG (room routes)**: `/api/room/info`, `/ws/room` and `/ws/gm` are refused
//! on the submit listener (404) and, on the GM listener, for every tunnel /
//! proxy / public context (403 on the canonical path; any spelling must stop
//! at 403/404). Requests carry WebSocket upgrade headers, so a request that
//! reached a socket handler would answer 426/101 instead.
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

use axum::http::{HeaderValue, Method};
use rewind_rumble_server::lobby::{
    self, Channel, GmClientMessage, LobbyState, Outbound, RoomClientMessage, RoomServerMessage, KICK_REASON_GM,
    KICK_REASON_RECLAIMED,
};
use rewind_rumble_server::AppState;
use serde_json::json;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::explore::Violation;
use crate::guard::{build, contexts, snapshot, variants, BodyKind, Ctx};
use crate::world::{send, Baseline, Who, World};

pub const ROOM_ROUTES: [&str; 3] = ["/api/room/info", "/ws/room", "/ws/gm"];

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
    format!("{}|{room}", snapshot(world).await)
}

/// Returns (requests sent, violations, self-check failures).
pub fn run_guard(base: &Baseline) -> (usize, Vec<Violation>, Vec<String>) {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let world = World::new(base, crate::world::limits(base.quota));
        let secrets: Vec<String> = Who::BOTH.iter().map(|w| world.fx(*w).token.clone()).collect();
        let a_name = world.state.store.lock().await.member(&world.fx(Who::A).id).unwrap().name.clone();
        let mut self_fail = Vec::new();

        // Controls: from this computer the room info works (and never carries a
        // token) and the socket handlers are reached (426: no real connection
        // to upgrade under oneshot). Without this, "refused" could mean "absent".
        let local = Ctx { name: "gm/local", gm_listener: true, peer: "127.0.0.1:41000", headers: vec![("host", "localhost:3001")] };
        for path in ROOM_ROUTES {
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
            } else if s == 403 || s == 404 || (200..300).contains(&s) {
                self_fail.push(format!("control GET {path} from localhost returned {s}; expected the socket handler (426)"));
            }
        }

        let mut before = fingerprint(&world).await;
        let mut sent = 0;
        let mut out = Vec::new();
        for ctx in contexts() {
            for path in ROOM_ROUTES {
                for m in [Method::GET, Method::HEAD] {
                    for uri in variants(path, &world.fx(Who::A).token) {
                        let Some(req) = build(&m, &uri, &BodyKind::None, &ctx) else { continue };
                        let router = if ctx.gm_listener { world.gm.clone() } else { world.submit.clone() };
                        let (s, resp) = send(router, with_upgrade(req)).await;
                        sent += 1;
                        let after = fingerprint(&world).await;
                        let text = String::from_utf8_lossy(&resp);
                        let mut why = Vec::new();
                        if after != before {
                            why.push("changed room or store state".to_string());
                        }
                        if secrets.iter().any(|t| text.contains(t.as_str())) || text.contains(&a_name) {
                            why.push("returned room/roster data".into());
                        }
                        if s != 403 && s != 404 {
                            why.push(format!("reached a handler (status {s}, expected 403/404)"));
                        }
                        let canonical = uri == path;
                        if canonical && ctx.gm_listener && s != 403 {
                            why.push(format!("guard did not refuse the canonical path (status {s}, expected 403)"));
                        }
                        if !ctx.gm_listener && s != 404 {
                            why.push(format!("mounted on the submit listener (status {s}, expected 404)"));
                        }
                        if !why.is_empty() {
                            out.push(Violation {
                                key: format!("GG|{}|GET {path}", ctx.name),
                                detail: format!(
                                    "{m} {uri} via {} (peer {}, headers {:?}) -> {s}: {}",
                                    if ctx.gm_listener { "GM listener" } else { "submit listener" },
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
        (sent, out, self_fail)
    })
}

// ---------------------------------------------------------------------------
// RM: seat ownership under every op order
// ---------------------------------------------------------------------------

const CONNS: usize = 3;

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
}

impl ROp {
    pub fn alphabet() -> Vec<ROp> {
        let mut v: Vec<ROp> = (0..CONNS).map(ROp::JoinA).collect();
        v.push(ROp::JoinB(1));
        v.push(ROp::Guest(2));
        v.push(ROp::Leave(0));
        v.extend((0..CONNS).map(ROp::Close));
        v.push(ROp::KickA);
        v
    }
    fn kind(self) -> &'static str {
        match self {
            ROp::JoinA(_) | ROp::JoinB(_) => "join-seat",
            ROp::Guest(_) => "join-guest",
            ROp::Leave(_) => "leave-seat",
            ROp::Close(_) => "disconnect",
            ROp::KickA => "kick-player",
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
        }
    }
}

/// What the spec says must hold, tracked independently of the engine.
#[derive(Default)]
struct Model {
    live: [bool; CONNS],
    seat: [Option<Seat>; CONNS],
    /// Kick reasons each conn must have been sent since the last check.
    expect_kick: [Option<&'static str>; CONNS],
    expect_assigned: [bool; CONNS],
}

impl Model {
    fn owner(&self, s: Seat) -> Option<usize> {
        (0..CONNS).find(|&i| self.seat[i] == Some(s))
    }
    fn claim(&mut self, c: usize, s: Seat) {
        if !self.live[c] {
            return;
        }
        if s != Seat::Guest {
            if let Some(o) = self.owner(s).filter(|&o| o != c) {
                // Superseded: told why, closed and revoked at once.
                self.seat[o] = None;
                self.live[o] = false;
                self.expect_kick[o] = Some(KICK_REASON_RECLAIMED);
            }
        }
        self.seat[c] = Some(s);
        self.expect_assigned[c] = true;
    }
    fn apply(&mut self, op: ROp) {
        match op {
            ROp::JoinA(c) => self.claim(c, Seat::A),
            ROp::JoinB(c) => self.claim(c, Seat::B),
            ROp::Guest(c) => self.claim(c, Seat::Guest),
            ROp::Leave(c) => {
                if self.live[c] {
                    self.seat[c] = None;
                }
            }
            ROp::Close(c) => {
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
        }
    }
}

struct Run {
    ids: [u64; CONNS],
    rx: Vec<Option<UnboundedReceiver<Outbound>>>,
    gm: u64,
    a: String,
    b: String,
}

async fn exec(state: &AppState, r: &mut Run, op: ROp) {
    match op {
        ROp::JoinA(c) => lobby::room_message(state, r.ids[c], RoomClientMessage::JoinSeat { member_id: r.a.clone() }).await,
        ROp::JoinB(c) => lobby::room_message(state, r.ids[c], RoomClientMessage::JoinSeat { member_id: r.b.clone() }).await,
        ROp::Guest(c) => {
            lobby::room_message(state, r.ids[c], RoomClientMessage::JoinGuest { name: format!("Guest{c}"), body_color: None, hat: None }).await
        }
        ROp::Leave(c) => lobby::room_message(state, r.ids[c], RoomClientMessage::LeaveSeat).await,
        ROp::Close(c) => {
            lobby::disconnect(state, r.ids[c]).await;
            // The socket task is gone, and so is its queue.
            r.rx[c] = None;
        }
        ROp::KickA => lobby::gm_message(state, r.gm, GmClientMessage::KickPlayer { member_id: r.a.clone() }).await,
    }
}

async fn check(state: &AppState, r: &mut Run, m: &mut Model) -> Vec<(&'static str, String)> {
    let mut v = Vec::new();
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
    if guest_seats != expected_guests {
        v.push(("RM2", format!("{guest_seats} guest seat(s) in the room, expected {expected_guests} (orphaned or lost guest)")));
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
            continue;
        };
        let mut kicked = None;
        let mut closed = false;
        let mut assigned = false;
        while let Ok(o) = rx.try_recv() {
            match o {
                Outbound::Msg(RoomServerMessage::Kicked { reason }) => kicked = Some(reason),
                Outbound::Msg(RoomServerMessage::SeatAssigned { .. }) => assigned = true,
                Outbound::Msg(RoomServerMessage::Error { code, message, .. }) => v.push(("RM4", format!("c{i} got error {code}: {message}"))),
                Outbound::Msg(_) => {}
                Outbound::Close => closed = true,
            }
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

/// One fresh scenario on `world` (room state reset, store untouched).
async fn scenario(world: &World, ops: &[ROp]) -> Option<(Violation, Vec<String>)> {
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::default();
    let mut ids = [0; CONNS];
    let mut rx = Vec::new();
    for id in ids.iter_mut() {
        let (c, r) = lobby::register(state, Channel::Room).await;
        *id = c;
        rx.push(Some(r));
    }
    let (gm, _gm_rx) = lobby::register(state, Channel::Gm).await;
    let mut run = Run { ids, rx, gm, a: world.fx(Who::A).id.clone(), b: world.fx(Who::B).id.clone() };
    let mut model = Model { live: [true; CONNS], ..Default::default() };
    let mut trace = Vec::new();
    for (n, op) in ops.iter().enumerate() {
        trace.push(format!("{}. {}", n + 1, op.describe()));
        exec(state, &mut run, *op).await;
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
            exec(state, &mut run, ROp::Close(i)).await;
            model.apply(ROp::Close(i));
            if let Some((prop, detail)) = check(state, &mut run, &mut model).await.into_iter().next() {
                return Some((Violation { key: format!("{prop}|disconnect@teardown|-"), detail }, trace));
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
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::default();
    let mut ids = [0; CONNS];
    let mut rx = Vec::new();
    for id in ids.iter_mut() {
        let (c, r) = lobby::register(state, Channel::Room).await;
        *id = c;
        rx.push(Some(r));
    }
    let (gm, _gm_rx) = lobby::register(state, Channel::Gm).await;
    let mut run = Run { ids, rx, gm, a: world.fx(Who::A).id.clone(), b: world.fx(Who::B).id.clone() };
    let mut model = Model { live: [true; CONNS], ..Default::default() };
    exec(state, &mut run, ROp::JoinA(1)).await; // model deliberately not updated
    let v = check(state, &mut run, &mut model).await;
    if !v.iter().any(|(p, _)| *p == "RM2") || !v.iter().any(|(p, _)| *p == "RM5") {
        return Some(format!("checker missed a seat owned behind the model's back (got {v:?})"));
    }
    let snap = serde_json::to_value(lobby::snapshot(state).await).unwrap();
    let shown = snap["players"].as_array().and_then(|p| p.iter().find(|p| p["memberId"] == json!(world.fx(Who::A).id)).cloned());
    if shown.is_none_or(|p| p["connected"] != true) {
        return Some("control: a joined seat is not shown as connected in the snapshot".into());
    }
    None
}
