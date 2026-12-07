//! #112 acceptance 4: the Sync Squads fuzz pass. Seeded runs of 10-12 bot
//! phones play Act 4 through the real lobby handlers (`lobby::handle_text`)
//! on a manual clock, with random reaction jitter (0-5 s), dropped and
//! duplicated actions, and phones that drop and come back mid-task (some
//! past the grace). Every run must:
//! - never soft-lock: the rocket launches within `BUDGET_MS` of stage 1 opening;
//! - never launch (tank full) before every seat still in the room has been in a
//!   successful squad (a seat gone longer than the grace is let off);
//! - never send a bot an `error` frame, never panic;
//! - keep the fuel and the tank moving forward only.
//!
//! `RR_FUZZ_SEEDS=n` runs more seeds (default 200). Failing seeds are listed.

use std::collections::BTreeSet;
use std::path::Path;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use rewind_rumble_server::lobby::{self, advance_clock, Channel, LobbyState, Outbound};
use rewind_rumble_server::show::TimerConfig;
use rewind_rumble_server::{gm_app, AppState, Config};
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};
use tower::ServiceExt;

const STEP_MS: u64 = 100;
/// Stage 1 open -> rocket launched, worst case allowed (10-12 phones, 0-5 s jitter, drops and reconnects).
const BUDGET_MS: i64 = 240_000;
/// A dropped phone stops holding the tank back after this long (`show::SEAT_GRACE_MS`).
const GRACE_MS: i64 = 20_000;
const ROSTER: [&str; 8] = ["grandma-rose", "grandpa-hal", "mom-claire", "dad-dave", "aunt-maya", "uncle-leo", "cousin-sam", "cousin-zoe"];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
}

struct Bot {
    seat: String,
    guest: bool,
    conn: Option<u64>,
    rx: Option<mpsc::UnboundedReceiver<Outbound>>,
    simple: bool,
    /// (squad id, attempt) this bot has already planned for.
    planned: BTreeSet<(String, u64)>,
    /// When it next presses, and for which squad/attempt.
    press: Vec<(i64, String, u64)>,
    /// Offline until (sim ms), when it rejoins.
    back_at: Option<i64>,
    offline_since: Option<i64>,
}

async fn send(state: &AppState, conn: u64, ch: Channel, v: &Value) {
    lobby::handle_text(state, conn, ch, &v.to_string()).await;
}

async fn boot(spice: &str, seed: u64) -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.timers = TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() };
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    let state = AppState::new(config).unwrap();
    for (m, uri, body) in [(Method::POST, "/api/gm/seed-demo", None), (Method::PUT, "/api/gm/spice", Some(json!({"spice": spice})))] {
        let req = Request::builder().method(m).uri(uri).header("content-type", "application/json");
        let res = gm_app(state.clone()).oneshot(req.body(body.map_or_else(Body::empty, |b: Value| Body::from(b.to_string()))).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
    *state.lobby.state.lock().await = LobbyState::with_show_seed(seed).with_manual_clock(1_000_000);
    (dir, state)
}

/// The newest public show from the room-wide broadcast (kept when nothing new arrived).
fn pump(events: &mut broadcast::Receiver<lobby::RoomServerMessage>, latest: &mut Value) {
    loop {
        match events.try_recv() {
            Ok(m) => {
                let v = serde_json::to_value(&m).unwrap();
                match v["type"].as_str() {
                    Some("show-state") => *latest = v["show"].clone(),
                    Some("snapshot") => *latest = v["room"]["showState"].clone(),
                    _ => {}
                }
            }
            Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => return,
        }
    }
}

/// Direct frames to a bot: its seat id, and any `error` (a failure).
fn inbox(bot: &mut Bot, errors: &mut Vec<String>) {
    let Some(rx) = bot.rx.as_mut() else { return };
    while let Ok(o) = rx.try_recv() {
        if let Outbound::Msg(m) = o {
            let v = serde_json::to_value(&m).unwrap();
            if v["type"] == "seat-assigned" && bot.seat.is_empty() {
                bot.seat = v["memberId"].as_str().unwrap().to_owned();
            }
            if v["type"] == "error" {
                errors.push(format!("{} got {v}", bot.seat));
            }
        }
    }
}

fn squads(show: &Value) -> Vec<Value> {
    show["coopState"]["squads"].as_array().cloned().unwrap_or_default()
}

fn member_ids(q: &Value) -> Vec<String> {
    q["members"].as_array().map(|m| m.iter().filter_map(|x| x["seatId"].as_str().map(str::to_owned)).collect()).unwrap_or_default()
}

/// What one passing run did (printed, so a run that never misses or drops shows up).
struct Stats {
    launched_ms: i64,
    done: u64,
    missed: u64,
    drops: u64,
}

/// One seeded run. `Err` names what went wrong.
async fn run(seed: u64) -> Result<Stats, String> {
    let mut rng = Rng(seed.wrapping_mul(0x2545_f491_4f6c_dd1d) ^ 0x112);
    let spice = if rng.chance(50) { "cozy" } else { "unhinged" };
    let (_dir, state) = boot(spice, seed).await;
    let mut events = state.lobby.tx.subscribe();
    let players = 10 + rng.below(3) as usize;
    let mut bots: Vec<Bot> = vec![];
    for i in 0..players {
        let (conn, rx) = lobby::register(&state, Channel::Room).await;
        let (seat, guest, join) = match ROSTER.get(i) {
            Some(m) => (m.to_string(), false, json!({"type": "join-seat", "memberId": m})),
            None => (String::new(), true, json!({"type": "join-guest", "name": format!("Guest {i}")})),
        };
        send(&state, conn, Channel::Room, &join).await;
        let simple = rng.chance(30);
        if simple {
            send(&state, conn, Channel::Room, &json!({"type": "show-play-mode", "simple": true})).await;
        }
        bots.push(Bot { seat, guest, conn: Some(conn), rx: Some(rx), simple, planned: BTreeSet::new(), press: vec![], back_at: None, offline_since: None });
    }
    let mut errors = vec![];
    for b in &mut bots {
        inbox(b, &mut errors);
    }
    let (gm, _gm_rx) = lobby::register(&state, Channel::Gm).await;
    send(&state, gm, Channel::Gm, &json!({"type": "show-jump-act", "phase": "act4_save_2026"})).await;
    let mut latest = Value::Null;
    pump(&mut events, &mut latest);
    send(&state, gm, Channel::Gm, &json!({"type": "show-next", "expectVersion": latest["version"]})).await;
    pump(&mut events, &mut latest);
    if latest["step"] != "stage1_switchboard" {
        return Err(format!("stage 1 did not open: {latest}"));
    }

    let mut now: i64 = 0;
    let mut played: BTreeSet<String> = BTreeSet::new();
    let mut fuel = 0u64;
    let tank_rank = |t: &Value| match t.as_str() {
        Some("filling") => 0,
        Some("held") => 1,
        Some("full") => 2,
        _ => 9,
    };
    let mut tank = 0;
    let mut full_checked = false;
    let mut drops = 2 + rng.below(3);
    let planned_drops = drops;
    let mut stage1 = Value::Null;
    while now <= BUDGET_MS {
        pump(&mut events, &mut latest);
        for b in &mut bots {
            inbox(b, &mut errors);
        }
        if !errors.is_empty() {
            return Err(format!("error frames at {now} ms: {:?}", &errors[..errors.len().min(3)]));
        }
        let step = latest["step"].as_str().unwrap_or("").to_owned();
        if latest["phase"] != "act4_save_2026" {
            return Err(format!("left Act 4 unexpectedly: {}", latest["phase"]));
        }
        if step == "launched" {
            if !full_checked {
                return Err(format!("launched at {now} ms without a full tank ever being observed (coop {stage1})"));
            }
            return Ok(Stats { launched_ms: now, done: stage1["tasksDone"].as_u64().unwrap_or(0), missed: stage1["tasksMissed"].as_u64().unwrap_or(0), drops: planned_drops - drops });
        }
        let coop = latest["coopState"].clone();
        if step == "stage1_switchboard" {
            stage1 = coop.clone();
            // Who has been in a successful squad (observed in the public frames).
            for q in squads(&latest).iter().filter(|q| q["phase"] == "success") {
                played.extend(member_ids(q));
            }
            let f = coop["fuel"].as_u64().unwrap_or(0);
            if f < fuel {
                return Err(format!("fuel went down {fuel} -> {f} at {now} ms"));
            }
            fuel = f;
            let t = tank_rank(&coop["tank"]);
            if t < tank || t == 9 {
                return Err(format!("tank moved back / unknown: {} at {now} ms", coop["tank"]));
            }
            tank = t;
            if t == 2 && !full_checked {
                full_checked = true;
                // Everyone still in the room (or gone for less than the grace) has played.
                for b in &bots {
                    let excused = b.offline_since.is_some_and(|s| now - s >= GRACE_MS);
                    if !excused && !played.contains(&b.seat) {
                        return Err(format!("tank full at {now} ms but {} never played (played: {played:?})", b.seat));
                    }
                }
            }
        }
        // Bots: plan presses for squads they are in, press when due, mash the vault.
        let visit = coop["missionVisit"].clone();
        for i in 0..bots.len() {
            let b = &mut bots[i];
            let Some(conn) = b.conn else { continue };
            if step == "stage2_vault_launch" && !coop["vaultCharged"].as_bool().unwrap_or(false) && rng.chance(50) {
                send(&state, conn, Channel::Room, &json!({"type": "show-coop-input", "stage": "vault", "controlId": "mash", "value": true})).await;
                continue;
            }
            if step != "stage1_switchboard" {
                continue;
            }
            for q in squads(&latest) {
                if q["phase"] != "open" || !member_ids(&q).contains(&b.seat) {
                    continue;
                }
                let attempt = q["attempt"].as_u64().unwrap_or(0);
                let id = q["id"].as_str().unwrap_or("").to_owned();
                let acted = q["members"].as_array().unwrap().iter().any(|m| m["seatId"] == b.seat.as_str() && m["acted"] == true);
                let key = (id.clone(), attempt);
                if !b.planned.contains(&key) {
                    b.planned.insert(key);
                    b.press.push((now + rng.below(5_001) as i64, id.clone(), attempt));
                } else if !acted && !b.press.iter().any(|p| p.1 == id && p.2 == attempt) && rng.chance(4) {
                    // Nothing happened (a dropped press): a real player presses again.
                    b.press.push((now + rng.below(1_500) as i64, id.clone(), attempt));
                }
            }
            let due: Vec<(i64, String, u64)> = b.press.iter().filter(|p| p.0 <= now).cloned().collect();
            b.press.retain(|p| p.0 > now);
            for (_, id, attempt) in due {
                if rng.chance(10) {
                    continue; // dropped on the way
                }
                let frame = json!({"type": "show-coop-input", "stage": "switchboard", "controlId": id, "value": true, "missionVisit": visit, "attempt": attempt, "simple": b.simple});
                send(&state, conn, Channel::Room, &frame).await;
                if rng.chance(15) {
                    send(&state, conn, Channel::Room, &frame).await; // duplicated
                }
            }
        }
        // Phones drop mid-task (preferring squad members) and come back, some after the grace.
        if step == "stage1_switchboard" && drops > 0 && rng.chance(2) {
            let busy: Vec<usize> = (0..bots.len()).filter(|&i| !bots[i].guest && bots[i].conn.is_some() && squads(&latest).iter().any(|q| member_ids(q).contains(&bots[i].seat))).collect();
            if let Some(&i) = busy.get(rng.below(busy.len().max(1) as u64) as usize) {
                drops -= 1;
                let b = &mut bots[i];
                lobby::disconnect(&state, b.conn.take().unwrap()).await;
                b.rx = None;
                b.press.clear();
                b.offline_since = Some(now);
                b.back_at = Some(now + 1_000 + rng.below(30_000) as i64);
            }
        }
        for b in &mut bots {
            if b.back_at.is_some_and(|t| t <= now) {
                let (conn, rx) = lobby::register(&state, Channel::Room).await;
                send(&state, conn, Channel::Room, &json!({"type": "join-seat", "memberId": b.seat})).await;
                if b.simple {
                    send(&state, conn, Channel::Room, &json!({"type": "show-play-mode", "simple": true})).await;
                }
                b.conn = Some(conn);
                b.rx = Some(rx);
                b.back_at = None;
                b.offline_since = None;
                b.planned.clear();
            }
        }
        advance_clock(&state, STEP_MS).await;
        now += STEP_MS as i64;
    }
    Err(format!("soft-lock: not launched after {BUDGET_MS} ms (step {}, coop {})", latest["step"], latest["coopState"]))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sync_squads_fuzz_never_soft_locks_launches_early_or_errors() {
    let seeds: u64 = match std::env::var("RR_FUZZ_SEEDS") {
        Ok(v) => v.trim().parse().unwrap_or_else(|_| panic!("RR_FUZZ_SEEDS={v:?} is not a seed count")),
        Err(_) => 200,
    };
    assert!(seeds > 0, "RR_FUZZ_SEEDS=0 runs no seeds: a vacuous pass proves nothing");
    let mut failing = vec![];
    let (mut slowest, mut done, mut missed, mut drops) = (0, 0, 0, 0);
    for seed in 1..=seeds {
        match run(seed).await {
            Ok(s) => {
                slowest = slowest.max(s.launched_ms);
                (done, missed, drops) = (done + s.done, missed + s.missed, drops + s.drops);
            }
            Err(e) => failing.push(format!("seed {seed}: {e}")),
        }
    }
    println!("{seeds} seeds: {} failed; slowest launch {slowest} ms; {done} tasks done, {missed} missed, {drops} phones dropped", failing.len());
    assert!(missed > 0 && drops > 0, "the fuzz never missed or dropped: it is not exercising anything");
    assert!(failing.is_empty(), "{} of {seeds} seeds failed:\n{}", failing.len(), failing.join("\n"));
}
