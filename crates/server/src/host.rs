//! DER-84: the host plays too. One phone is both a `/play` controller and a
//! small host bar, after the laptop pairs it.
//!
//! Access rules:
//! * Pairing starts only from THIS computer: `POST /api/gm/host-pair` answers
//!   a loopback peer only (on top of `gm_guard`). It shows a one-time code
//!   (8 Crockford characters, 40 bits) that lives [`HostLimits::code_ttl_ms`]
//!   and is good for one use. The code goes on the laptop's `/gm` and in a
//!   `/play#pair=` link (a fragment, so it never reaches a server log); the TV
//!   never shows it.
//! * `POST /api/host/pair` on the GM listener redeems it. Every attempt costs a
//!   token from the caller's bucket ([`HostLimits::per_client_attempts`]), a
//!   code dies after [`HostLimits::max_wrong_per_code`] wrong tries from anyone,
//!   and the comparison is constant time. The right code sets the `rr_host`
//!   cookie (HttpOnly, SameSite=Strict): a fresh 256-bit token the server
//!   keeps only as a SHA-256 hash and never logs.
//! * One phone is host at a time. A new pairing, Revoke on `/gm` or a server
//!   restart ends the old one and closes its `/ws/host` sockets. A pairing
//!   also ends on the server after `Limits::host_session_ms` (12 hours, the
//!   cookie's lifetime): the token stops working and an open socket is closed
//!   on its next command.
//! * The token opens `/ws/host` and nothing else. That socket accepts only
//!   [`HostCommand`], the live-show commands the host bar needs, and
//!   [`HostRoomMessage`] (DER-108: QR snap, soundboard, roster, new join
//!   code; DER-180: room pause); everything else (Studio, imports, uploads,
//!   invites, lobby reset, TV mute) is not a variant, so it fails to parse.
//!   `show-start` is one, but only from the lobby: once a run has begun the
//!   host phone cannot restart it. DER-180: `show-jump-act` is one too, but
//!   never to the lobby (that reset stays on the laptop), and it and
//!   `show-set-auto-advance` carry a required `expectVersion`.
//!   The pairing epoch and that lobby rule are checked under the same lobby
//!   lock that applies the command, so a frame in flight during Revoke or a
//!   re-pair never lands.
//! * Every host route lives on the GM listener behind `gm_guard` and checks
//!   [`external_request_reason`] again itself, so a request through any
//!   tunnel or proxy is refused even with a valid token. The guest listener
//!   (the only tunnel-safe port) mounts none of them.
//!
//! Judging (DER-123): the host socket never receives `show-host-cues`, but it
//! does get `show-host-key` ([`crate::show::HostKey`]): the open Feud board's
//! answers and points and the open Jeopardy clue's response, so the host can
//! rule on a spoken answer from the couch. Live answers, survey tallies, who a
//! clue is about and who wrote which ending stay on the laptop's `/gm`. The
//! key goes to this socket only; the phone's own `/ws/room` (and the TV) never
//! see it (`tests/host_remote.rs`, `the_host_socket_gets_the_judging_key_and_no_tv_or_player_socket_does`).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{Request, State, WebSocketUpgrade};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiJson};
use crate::pairing::{self, no_store, peer_of, take_code, token_hash, token_matches, ConnectInfoOpt, PendingCode};
use crate::security::{client_key, cookie_value, external_request_reason, generate_token, RateLimiter};
use crate::show::{BingoAction, FeudTeam, ShowGmCommand, ShowPhase};
use crate::AppState;

/// The host phone's session cookie (HttpOnly; the page script never sees it).
pub const HOST_COOKIE: &str = "rr_host";
/// The host cookie lasts a party night at most (the pairing ends on restart anyway).
pub const HOST_COOKIE_MAX_AGE_SECS: u64 = 12 * 60 * 60;
/// Longest phone label kept for the `/gm` "Paired:" line.
pub const MAX_LABEL_CHARS: usize = 40;

/// Tunable pairing limits.
#[derive(Debug, Clone)]
pub struct HostLimits {
    /// How long a pairing code works after the laptop shows it.
    pub code_ttl_ms: u64,
    /// Wrong codes (from anyone) before the pending code is thrown away.
    pub max_wrong_per_code: u32,
    /// Pairing attempts one client may make in a burst ...
    pub per_client_attempts: f64,
    /// ... refilled at this rate.
    pub per_client_refill_per_sec: f64,
}

impl Default for HostLimits {
    fn default() -> Self {
        Self { code_ttl_ms: 120_000, max_wrong_per_code: 5, per_client_attempts: 5.0, per_client_refill_per_sec: 1.0 / 30.0 }
    }
}

#[derive(Debug, Clone)]
struct Paired {
    token_hash: [u8; 32],
    label: String,
    address: String,
    paired_at: String,
    epoch: u64,
    /// The server ends the pairing here, whatever the phone's cookie says.
    expires_at: Instant,
}

#[derive(Debug, Default)]
struct PairState {
    pending: Option<PendingCode>,
    paired: Option<Paired>,
    /// Bumped by every pairing and every revoke; a host socket carries the
    /// epoch it was admitted under and is refused once it moves on.
    epoch: u64,
}

/// Why a pairing attempt failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairRefusal {
    /// No live code, an expired or used one, or the wrong one.
    BadCode,
    /// This client is out of attempts for now.
    Limited,
}

/// What `/gm` shows about pairing (never the token, never the code).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPairStatus {
    /// Milliseconds the shown code still works, if one is pending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired: Option<PairedHost>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedHost {
    pub label: String,
    pub address: String,
    pub paired_at: String,
    /// Host sockets open right now.
    pub online: usize,
}

/// `POST /api/gm/host-pair`: the code the laptop shows, once.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPairStart {
    pub code: String,
    /// `<Wi-Fi app base>/play#pair=<code>` for the `/gm` QR.
    pub pair_url: String,
    pub expires_in_ms: u64,
}

/// The pairing state: at most one pending code and one paired phone.
#[derive(Debug)]
pub struct HostPairing {
    limits: HostLimits,
    session: Duration,
    state: Mutex<PairState>,
    attempts: RateLimiter,
}

impl HostPairing {
    pub fn new(limits: HostLimits, session: Duration) -> Self {
        let attempts = RateLimiter::new(limits.per_client_attempts, limits.per_client_refill_per_sec);
        Self { limits, session, state: Mutex::new(PairState::default()), attempts }
    }

    /// The state at `now`: a pairing past its time has ended (epoch bumped),
    /// so every check below refuses it.
    fn lock_at(&self, now: Instant) -> std::sync::MutexGuard<'_, PairState> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.paired.as_ref().is_some_and(|p| now >= p.expires_at) {
            st.paired = None;
            st.epoch += 1;
            tracing::info!("host pairing: the host phone's pairing expired");
        }
        st
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, PairState> {
        self.lock_at(Instant::now())
    }

    /// A fresh one-time code (replacing any pending one). The paired phone
    /// stays paired until another phone redeems this code.
    pub fn start(&self, now: Instant) -> String {
        let pending = PendingCode::fresh(now, self.limits.code_ttl_ms);
        let code = pending.code().to_string();
        self.lock().pending = Some(pending);
        code
    }

    /// Redeems `offered` for `client`. On success the pending code is spent,
    /// any earlier pairing ends, and the new token (shown once) plus its epoch
    /// come back.
    pub fn redeem(&self, client: &str, offered: &str, label: &str, address: &str, now: Instant) -> Result<(String, u64), PairRefusal> {
        if !self.attempts.try_acquire(client) {
            tracing::warn!("host pairing: client {client} is out of attempts");
            return Err(PairRefusal::Limited);
        }
        let mut st = self.lock_at(now);
        if !take_code(&mut st.pending, offered, now, self.limits.max_wrong_per_code) {
            return Err(PairRefusal::BadCode);
        }
        st.epoch += 1;
        let token = generate_token();
        let epoch = st.epoch;
        st.paired = Some(Paired {
            token_hash: token_hash(&token),
            label: clean_label(label),
            address: address.to_string(),
            paired_at: chrono::Utc::now().to_rfc3339(),
            epoch,
            expires_at: now + self.session,
        });
        tracing::info!("host pairing: a phone at {address} is now the host remote");
        Ok((token, epoch))
    }

    /// The epoch of the live pairing `token` belongs to (constant time).
    pub fn verify(&self, token: &str) -> Option<u64> {
        let st = self.lock();
        let p = st.paired.as_ref()?;
        token_matches(&p.token_hash, token).then_some(p.epoch)
    }

    /// Whether a socket admitted under `epoch` may still act (its pairing
    /// neither replaced, revoked nor expired).
    pub fn is_current(&self, epoch: u64) -> bool {
        self.is_current_at(epoch, Instant::now())
    }

    /// [`Self::is_current`] at `now`.
    pub fn is_current_at(&self, epoch: u64, now: Instant) -> bool {
        self.lock_at(now).paired.as_ref().is_some_and(|p| p.epoch == epoch)
    }

    /// Bumps on every pairing and revoke (the model checker watches it).
    pub fn epoch(&self) -> u64 {
        self.lock().epoch
    }

    /// Ends the pairing and any pending code. `true` if a phone was paired.
    pub fn revoke(&self) -> bool {
        let mut st = self.lock();
        st.pending = None;
        st.epoch += 1;
        st.paired.take().is_some()
    }

    pub fn status(&self, now: Instant, online: usize) -> HostPairStatus {
        let st = self.lock_at(now);
        HostPairStatus {
            pending_ms: pairing::pending_ms(&st.pending, now),
            paired: st.paired.as_ref().map(|p| PairedHost { label: p.label.clone(), address: p.address.clone(), paired_at: p.paired_at.clone(), online }),
        }
    }
}

fn clean_label(raw: &str) -> String {
    pairing::clean_label(raw, MAX_LABEL_CHARS, "Host phone")
}

// ---------------------------------------------------------------------------
// The host bar's command whitelist
// ---------------------------------------------------------------------------

/// Every `show-*` frame `/ws/host` accepts. Each maps onto the GM's own
/// [`ShowGmCommand`] and runs through the same path as `/ws/gm`. Not here (so
/// refused as `invalid_message`): the lobby reset, choosing a Goal Bingo
/// member, Mission Control excuses and team shuffles.
/// The room commands the host may send are [`HostRoomMessage`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum HostCommand {
    /// Refused unless the room is in the lobby (a late tap never
    /// replaces a run that has begun), checked where the show is mutated.
    ShowStart {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowNext {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowReveal {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowSkip {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowUnfreeze {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowForceLaunch {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowTimerPause {
        paused: bool,
        expect_version: u64,
    },
    ShowTimerExtend {
        add_ms: u64,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowJumpRound {
        round_index: usize,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudReveal {
        tile: usize,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudStrike {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudSetControl {
        team: FeudTeam,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudReopenBuzz {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudRevealAll {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowFeudSwapRep {
        team: FeudTeam,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowJeopardyPick {
        category: usize,
        row: usize,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowJeopardyJudge {
        correct: bool,
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowJeopardySkip {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowJeopardyBack {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    /// DER-108: Goal Bingo from the host phone. The phone never sees which
    /// squares are done (those are host cues); it only picks what to reveal.
    ShowBingoAction {
        action: HostBingoStep,
        #[serde(default)]
        cell_index: Option<usize>,
        expect_version: u64,
    },
    /// DER-180: the Act Jumper. Any act or the Finale, never the lobby (that
    /// reset would wipe a running show, so it stays on the laptop). The GM's
    /// own command carries no version; this one must, checked against the
    /// show's `version` under the lock that applies it.
    ShowJumpAct { phase: ShowPhase, expect_version: u64 },
    /// DER-180: the host bar's Auto-advance switch, versioned like the jump.
    ShowSetAutoAdvance { enabled: bool, expect_version: u64 },
}

impl HostCommand {
    /// The `version` a command was tapped against when the GM command it maps
    /// onto has no place for one (the act jump, the auto-advance switch). The
    /// show path refuses the command unless the show is still at it.
    pub fn pinned_version(&self) -> Option<u64> {
        match self {
            HostCommand::ShowJumpAct { expect_version, .. } | HostCommand::ShowSetAutoAdvance { expect_version, .. } => Some(*expect_version),
            _ => None,
        }
    }
}

/// The Goal Bingo steps the host phone may take (`show-bingo-action`'s `action`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HostBingoStep {
    NextMember,
    StampAll,
    StampNext,
    /// Needs `cellIndex`.
    SpotlightCell,
}

/// DER-108: the room commands `/ws/host` accepts, each the laptop's own
/// [`crate::lobby::GmClientMessage`] or join-code rotation, applied by the same
/// code. Every one that changes the room carries the snapshot's `roomVersion`
/// (`expect_version`, required) and a kick also the seat's `occupant`, checked
/// under the lock that applies it, so a tap the laptop or a double tap already
/// answered changes nothing. A sound changes no state, so it carries none.
/// TV mute, Unstick All and the legacy phase switch stay on `/gm`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum HostRoomMessage {
    SetQrSnapped { snapped: bool, expect_version: u64 },
    PlaySfx { clip: crate::lobby::SoundboardClipId },
    KickPlayer { member_id: String, occupant: u64, expect_version: u64 },
    AddGuest { name: String, expect_version: u64 },
    /// New join code: every guest-listener phone is closed, as from `/gm`.
    RotateJoinCode { expect_version: u64 },
    /// DER-180: pause or resume the whole room (the laptop's own `set-paused`),
    /// versioned by the snapshot's `pauseVersion` (not `roomVersion`).
    SetPaused { paused: bool, expect_version: u64 },
}

impl TryFrom<HostCommand> for ShowGmCommand {
    type Error = &'static str;

    fn try_from(c: HostCommand) -> Result<Self, Self::Error> {
        use HostCommand as H;
        use ShowGmCommand as G;
        Ok(match c {
            H::ShowStart { expect_version } => G::ShowStart { expect_version },
            H::ShowNext { expect_version } => G::ShowNext { expect_version },
            H::ShowReveal { expect_version } => G::ShowReveal { expect_version },
            H::ShowSkip { expect_version } => G::ShowSkip { expect_version },
            H::ShowUnfreeze { expect_version } => G::ShowUnfreeze { expect_version },
            H::ShowForceLaunch { expect_version } => G::ShowForceLaunch { expect_version },
            H::ShowTimerPause { paused, expect_version } => G::ShowTimerPause { paused, expect_version },
            H::ShowTimerExtend { add_ms, expect_version } => G::ShowTimerExtend { add_ms, expect_version },
            H::ShowJumpRound { round_index, expect_version } => G::ShowJumpRound { round_index, expect_version },
            H::ShowFeudReveal { tile, expect_version } => G::ShowFeudReveal { tile, expect_version },
            H::ShowFeudStrike { expect_version } => G::ShowFeudStrike { expect_version },
            H::ShowFeudSetControl { team, expect_version } => G::ShowFeudSetControl { team, expect_version },
            H::ShowFeudReopenBuzz { expect_version } => G::ShowFeudReopenBuzz { expect_version },
            H::ShowFeudRevealAll { expect_version } => G::ShowFeudRevealAll { expect_version },
            H::ShowFeudSwapRep { team, expect_version } => G::ShowFeudSwapRep { team, expect_version },
            H::ShowJeopardyPick { category, row, expect_version } => G::ShowJeopardyPick { category, row, expect_version },
            H::ShowJeopardyJudge { correct, expect_version } => G::ShowJeopardyJudge { correct, expect_version },
            H::ShowJeopardySkip { expect_version } => G::ShowJeopardySkip { expect_version },
            H::ShowJeopardyBack { expect_version } => G::ShowJeopardyBack { expect_version },
            H::ShowBingoAction { action, cell_index, expect_version } => G::ShowBingoAction {
                action: match (action, cell_index) {
                    (HostBingoStep::NextMember, _) => BingoAction::NextMember,
                    (HostBingoStep::StampAll, _) => BingoAction::StampAll,
                    (HostBingoStep::StampNext, _) => BingoAction::StampNext,
                    (HostBingoStep::SpotlightCell, Some(cell_index)) => BingoAction::SpotlightCell { cell_index },
                    (HostBingoStep::SpotlightCell, None) => return Err("spotlight_cell needs cellIndex"),
                },
                expect_version,
            },
            H::ShowJumpAct { phase: ShowPhase::Lobby, .. } => return Err("the host phone cannot reset the show to the lobby; use the laptop"),
            H::ShowJumpAct { phase, .. } => G::ShowJumpAct { phase },
            H::ShowSetAutoAdvance { enabled, .. } => G::ShowSetAutoAdvance { enabled },
        })
    }
}

// ---------------------------------------------------------------------------
// HTTP + WebSocket endpoints
// ---------------------------------------------------------------------------

/// Defense in depth for every host route: the same refusal `gm_guard` makes
/// (tunnel, proxy or public indicators), checked again here so the token can
/// never ride a tunnel even if this router were ever mounted elsewhere.
async fn lan_only(req: Request, next: Next) -> Response {
    let ip = peer_of(req.extensions());
    if let Some(reason) = external_request_reason(req.headers(), ip) {
        tracing::warn!("blocked host-remote request: {reason}");
        return ApiError::forbidden("The host remote works only on your home Wi-Fi").into_response();
    }
    next.run(req).await
}

/// The pairing controls answer only the laptop itself (a loopback peer).
async fn laptop_only(req: Request, next: Next) -> Response {
    if !pairing::is_laptop(peer_of(req.extensions()), req.headers()) {
        tracing::warn!("blocked host pairing control from a non-loopback peer");
        return ApiError::forbidden("Pair the host phone from /gm on the laptop running the game").into_response();
    }
    next.run(req).await
}

/// `/api/gm/host-pair` (nested under the guarded GM API by the caller).
pub fn gm_router() -> Router<AppState> {
    Router::new()
        .route("/host-pair", get(pair_status).post(pair_start).delete(pair_revoke))
        .route_layer(axum::middleware::from_fn(laptop_only))
}

/// `/api/host/*` and `/ws/host` on the GM listener (wrapped in `gm_guard` by the caller).
pub fn phone_router() -> Router<AppState> {
    Router::new()
        .route("/api/host/pair", axum::routing::post(pair_redeem))
        .route("/api/host/me", get(host_me))
        .route("/ws/host", get(ws_host))
        .route_layer(axum::middleware::from_fn(lan_only))
}

async fn online(state: &AppState) -> usize {
    crate::lobby::host_socket_count(state).await
}

async fn pair_status(State(state): State<AppState>) -> Json<HostPairStatus> {
    let n = online(&state).await;
    Json(state.host.status(Instant::now(), n))
}

async fn pair_start(State(state): State<AppState>) -> Response {
    let code = state.host.start(Instant::now());
    let body = HostPairStart {
        pair_url: format!("{}/play#pair={code}", state.config.lan_app_base_url),
        code,
        expires_in_ms: state.config.limits.host.code_ttl_ms,
    };
    no_store(Json(body).into_response())
}

async fn pair_revoke(State(state): State<AppState>) -> Json<HostPairStatus> {
    crate::lobby::change_host_pairing(&state, |h| (h.revoke(), true)).await;
    let n = online(&state).await;
    Json(state.host.status(Instant::now(), n))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairBody {
    code: String,
    #[serde(default)]
    label: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HostMe {
    host: bool,
}

/// A browser page may pair or open `/ws/host` only from this very
/// origin (Origin host:port == Host), not from another device or port on the
/// LAN. Clients that send no Origin (not a browser) are unaffected.
fn foreign_origin(headers: &HeaderMap) -> Option<Response> {
    (!crate::lobby::same_origin(headers)).then(|| ApiError::forbidden("The host remote only accepts the game's own pages").into_response())
}

async fn pair_redeem(State(state): State<AppState>, ConnectInfoOpt(ip): ConnectInfoOpt, headers: HeaderMap, ApiJson(body): ApiJson<PairBody>) -> Response {
    if let Some(refused) = foreign_origin(&headers) {
        return no_store(refused);
    }
    let client = client_key(ip, &headers);
    let address = ip.map(|i| i.to_string()).unwrap_or_else(|| "unknown".into());
    // The phone that held the old pairing is closed in the same step.
    let redeemed = crate::lobby::change_host_pairing(&state, |h| {
        let r = h.redeem(&client, &body.code, &body.label, &address, Instant::now());
        let paired = r.is_ok();
        (r, paired)
    })
    .await;
    match redeemed {
        Ok((token, _)) => {
            let cookie = format!("{HOST_COOKIE}={token}; Max-Age={HOST_COOKIE_MAX_AGE_SECS}; Path=/; HttpOnly; SameSite=Strict");
            let mut res = Json(HostMe { host: true }).into_response();
            res.headers_mut().append(header::SET_COOKIE, HeaderValue::from_str(&cookie).expect("token is base64url"));
            no_store(res)
        }
        Err(PairRefusal::BadCode) => no_store(
            ApiError::new(StatusCode::FORBIDDEN, "bad_pair_code", "That pairing code didn't work. Ask the laptop for a new one.").into_response(),
        ),
        Err(PairRefusal::Limited) => {
            let mut res = ApiError::rate_limited().into_response();
            res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("30"));
            no_store(res)
        }
    }
}

/// The live pairing epoch of this request's `rr_host` cookie.
pub fn host_epoch(state: &AppState, headers: &HeaderMap) -> Option<u64> {
    cookie_value(headers, HOST_COOKIE).and_then(|t| state.host.verify(t))
}

async fn host_me(State(state): State<AppState>, headers: HeaderMap) -> Response {
    no_store(Json(HostMe { host: host_epoch(&state, &headers).is_some() }).into_response())
}

async fn ws_host(State(state): State<AppState>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if let Some(refused) = foreign_origin(&headers) {
        return refused;
    }
    let Some(epoch) = host_epoch(&state, &headers) else {
        return ApiError::new(StatusCode::UNAUTHORIZED, "not_host", "This phone isn't paired as the host. Pair it from /gm on the laptop.").into_response();
    };
    crate::lobby::upgrade_host(state, ws, epoch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn pairing() -> HostPairing {
        HostPairing::new(HostLimits { code_ttl_ms: 60_000, max_wrong_per_code: 3, per_client_attempts: 100.0, per_client_refill_per_sec: 0.0 }, Duration::from_secs(3600))
    }

    #[test]
    fn a_code_pairs_once_and_the_token_verifies_until_revoked() {
        let p = pairing();
        let t0 = Instant::now();
        let code = p.start(t0);
        assert_eq!(code.len(), 8);
        let (token, epoch) = p.redeem("192.168.1.9", &code.to_ascii_lowercase(), "Derek", "192.168.1.9", t0).unwrap();
        assert_eq!(token.len(), 43);
        assert_eq!(p.verify(&token), Some(epoch));
        assert!(p.is_current(epoch));
        // Single use.
        assert_eq!(p.redeem("192.168.1.9", &code, "Derek", "192.168.1.9", t0), Err(PairRefusal::BadCode));
        assert!(p.revoke());
        assert_eq!(p.verify(&token), None);
        assert!(!p.is_current(epoch));
    }

    #[test]
    fn a_pairing_ends_when_its_session_is_up() {
        let p = pairing();
        let t0 = Instant::now();
        let code = p.start(t0);
        let (token, epoch) = p.redeem("a", &code, "", "a", t0).unwrap();
        let end = t0 + Duration::from_secs(3600);
        assert!(p.is_current_at(epoch, end - Duration::from_millis(1)));
        assert!(!p.is_current_at(epoch, end), "an open socket's commands stop at the session end");
        assert_eq!(p.verify(&token), None, "and the token stops working");
        assert!(p.status(end, 0).paired.is_none());
    }

    #[test]
    fn an_expired_code_is_refused() {
        let p = pairing();
        let t0 = Instant::now();
        let code = p.start(t0);
        assert_eq!(p.redeem("a", &code, "", "a", t0 + Duration::from_millis(60_000)), Err(PairRefusal::BadCode));
        assert!(p.status(t0, 0).pending_ms.is_none() || p.status(t0 + Duration::from_secs(61), 0).pending_ms.is_none());
    }

    #[test]
    fn a_code_dies_after_too_many_wrong_tries() {
        let p = pairing();
        let t0 = Instant::now();
        let code = p.start(t0);
        for _ in 0..3 {
            assert_eq!(p.redeem("x", "ZZZZZZZZ", "", "x", t0), Err(PairRefusal::BadCode));
        }
        assert_eq!(p.redeem("y", &code, "", "y", t0), Err(PairRefusal::BadCode), "the right code after the cap is dead");
    }

    #[test]
    fn attempts_are_rate_limited_per_client_before_the_code_is_compared() {
        let p = HostPairing::new(HostLimits { code_ttl_ms: 60_000, max_wrong_per_code: 100, per_client_attempts: 2.0, per_client_refill_per_sec: 0.0 }, Duration::from_secs(3600));
        let t0 = Instant::now();
        let code = p.start(t0);
        assert_eq!(p.redeem("x", "ZZZZZZZZ", "", "x", t0), Err(PairRefusal::BadCode));
        assert_eq!(p.redeem("x", "ZZZZZZZY", "", "x", t0), Err(PairRefusal::BadCode));
        assert_eq!(p.redeem("x", &code, "", "x", t0), Err(PairRefusal::Limited));
        assert!(p.redeem("other", &code, "", "other", t0).is_ok());
    }

    #[test]
    fn a_new_pairing_retires_the_old_phone() {
        let p = pairing();
        let t0 = Instant::now();
        let (old, e1) = p.redeem("a", &p.start(t0), "", "a", t0).unwrap();
        let (new, e2) = p.redeem("b", &p.start(t0), "", "b", t0).unwrap();
        assert_eq!(p.verify(&old), None);
        assert_eq!(p.verify(&new), Some(e2));
        assert!(!p.is_current(e1));
    }

    #[test]
    fn labels_are_trimmed_and_bounded() {
        assert_eq!(clean_label("  "), "Host phone");
        assert_eq!(clean_label("Derek\u{7}"), "Derek");
        assert_eq!(clean_label(&"x".repeat(90)).chars().count(), MAX_LABEL_CHARS);
    }

    #[test]
    fn the_whitelist_refuses_everything_but_live_show_commands() {
        for bad in [
            r#"{"type":"show-reset-lobby"}"#,
            r#"{"type":"show-jump-act","phase":"lobby"}"#,
            r#"{"type":"show-bingo-action","action":"stamp_all"}"#,
            r#"{"type":"show-bingo-action","action":"select_member","memberId":"x","expectVersion":1}"#,
            r#"{"type":"show-coop-excuse","seatId":"x"}"#,
            r#"{"type":"show-set-auto-advance","enabled":false}"#,
            r#"{"type":"show-jump-act","phase":"finale_awards"}"#,
            r#"{"type":"show-jump-act","phase":"finale_awards","expectVersion":null}"#,
            r#"{"type":"show-feud-shuffle-teams"}"#,
            r#"{"type":"kick-player","memberId":"x"}"#,
            r#"{"type":"set-paused","paused":true}"#,
            r#"{"type":"add-guest","name":"x"}"#,
            r#"{"type":"show-next","expectVersion":1,"phase":"lobby"}"#,
        ] {
            assert!(serde_json::from_str::<HostCommand>(bad).is_err(), "{bad}");
        }
        let ok: HostCommand = serde_json::from_str(r#"{"type":"show-jeopardy-judge","correct":true,"expectVersion":4}"#).unwrap();
        let gm = serde_json::to_value(ShowGmCommand::try_from(ok).unwrap()).unwrap();
        assert_eq!(gm, serde_json::json!({"type": "show-jeopardy-judge", "correct": true, "expectVersion": 4}));
    }

    /// DER-180: the Act Jumper reaches every act and the Finale with the
    /// version it was tapped against; the lobby reset never maps to a command.
    #[test]
    fn the_act_jumper_needs_a_version_and_never_resets_to_the_lobby() {
        let jump: HostCommand = serde_json::from_str(r#"{"type":"show-jump-act","phase":"act3_hot_seat","expectVersion":7}"#).unwrap();
        assert_eq!(jump.pinned_version(), Some(7));
        let gm = serde_json::to_value(ShowGmCommand::try_from(jump).unwrap()).unwrap();
        assert_eq!(gm, serde_json::json!({"type": "show-jump-act", "phase": "act3_hot_seat"}));
        let lobby: HostCommand = serde_json::from_str(r#"{"type":"show-jump-act","phase":"lobby","expectVersion":7}"#).unwrap();
        assert!(ShowGmCommand::try_from(lobby).is_err());
        let auto: HostCommand = serde_json::from_str(r#"{"type":"show-set-auto-advance","enabled":false,"expectVersion":2}"#).unwrap();
        assert_eq!(auto.pinned_version(), Some(2));
        let gm = serde_json::to_value(ShowGmCommand::try_from(auto).unwrap()).unwrap();
        assert_eq!(gm, serde_json::json!({"type": "show-set-auto-advance", "enabled": false}));
        let next: HostCommand = serde_json::from_str(r#"{"type":"show-next","expectVersion":2}"#).unwrap();
        assert_eq!(next.pinned_version(), None, "versions the GM command carries itself are checked there");
    }

    /// DER-108: the host phone stamps Goal Bingo with the GM's own versioned
    /// command (the same JSON the laptop sends); a spotlight needs its square.
    #[test]
    fn the_host_phone_sends_the_gms_bingo_command() {
        for frame in [
            r#"{"type":"show-bingo-action","action":"stamp_next","expectVersion":3}"#,
            r#"{"type":"show-bingo-action","action":"stamp_all","expectVersion":3}"#,
            r#"{"type":"show-bingo-action","action":"next_member","expectVersion":3}"#,
            r#"{"type":"show-bingo-action","action":"spotlight_cell","cellIndex":7,"expectVersion":3}"#,
        ] {
            let host: HostCommand = serde_json::from_str(frame).unwrap();
            let gm: ShowGmCommand = serde_json::from_str(frame).unwrap();
            assert_eq!(serde_json::to_value(ShowGmCommand::try_from(host).unwrap()).unwrap(), serde_json::to_value(gm).unwrap(), "{frame}");
        }
        let no_cell: HostCommand = serde_json::from_str(r#"{"type":"show-bingo-action","action":"spotlight_cell","expectVersion":3}"#).unwrap();
        assert!(ShowGmCommand::try_from(no_cell).is_err());
    }

    /// DER-108: the room commands the host phone may send, and the ones it may not.
    #[test]
    fn the_host_room_whitelist_is_qr_sound_roster_join_code_and_pause() {
        for ok in [
            r#"{"type":"set-qr-snapped","snapped":true,"expectVersion":4}"#,
            r#"{"type":"play-sfx","clip":"airhorn"}"#,
            r#"{"type":"kick-player","memberId":"x","occupant":2,"expectVersion":4}"#,
            r#"{"type":"add-guest","name":"Nana","expectVersion":4}"#,
            r#"{"type":"rotate-join-code","expectVersion":4}"#,
            r#"{"type":"set-paused","paused":true,"expectVersion":4}"#,
        ] {
            assert!(serde_json::from_str::<HostRoomMessage>(ok).is_ok(), "{ok}");
        }
        for bad in [
            // Fix round 1: a room change without the version it was tapped against, or a kick
            // that does not name the phone it means, is not a command.
            r#"{"type":"set-qr-snapped","snapped":true}"#,
            r#"{"type":"kick-player","memberId":"x","expectVersion":4}"#,
            r#"{"type":"kick-player","memberId":"x","occupant":2}"#,
            r#"{"type":"add-guest","name":"Nana"}"#,
            r#"{"type":"rotate-join-code"}"#,
            r#"{"type":"show-timer-pause","paused":true}"#,
            r#"{"type":"set-paused","paused":true}"#,
            r#"{"type":"set-tv-muted","muted":true}"#,
            r#"{"type":"unstick-all"}"#,
            r#"{"type":"set-phase","phase":"lobby"}"#,
            r#"{"type":"kick-player","memberId":"x","extra":1}"#,
        ] {
            assert!(serde_json::from_str::<HostRoomMessage>(bad).is_err(), "{bad}");
        }
    }

    /// Revoke moves the epoch only under the lobby lock,
    /// the lock a host command is checked and applied under, so a command
    /// that passed the check always lands before the pairing ends, never after.
    #[tokio::test]
    async fn revoke_waits_for_a_host_command_holding_the_lobby_lock() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let now = Instant::now();
        let (_, epoch) = state.host.redeem("p", &state.host.start(now), "", "p", now).unwrap();
        let applying = state.lobby.state.lock().await;
        let revoke = tokio::spawn(pair_revoke(State(state.clone())));
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(state.host.is_current(epoch), "the epoch never moves under an applying command");
        drop(applying);
        let _ = revoke.await.unwrap();
        assert!(!state.host.is_current(epoch));
    }
}
