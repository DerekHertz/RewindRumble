//!
//!
//!
//!

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc, Mutex};

use crate::error::ApiError;
use crate::host::{HostCommand, HostRoomMessage};
use crate::model::{now_iso, AvatarConfig, MemberRecord, ToyColorId, ToyHatId, UrlScope};
use crate::security::is_local_host;
use crate::show::{
    self, AnswerInput, AnswerView, DeckSource, HostCues, HostKey, Outcome, RevealMember, SeatRef, ShowCtx, ShowEngine, ShowError, ShowGmCommand, ShowPhase,
    ShowReaction, ShowRoomCommand, ShowStateSnapshot,
};
use crate::AppState;

pub const MAX_GUESTS: usize = 20;
pub const MAX_GUEST_NAME_CHARS: usize = 24;
/// Largest client frame accepted on either socket.
pub const MAX_WS_MESSAGE_BYTES: usize = 16 * 1024;
const BROADCAST_CAPACITY: usize = 512;

// ---------------------------------------------------------------------------
// Wire types (mirror packages/protocol/src/lobby.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum RoomPhase {
    #[default]
    #[serde(rename = "lobby")]
    Lobby,
    #[serde(rename = "act-1-receipts")]
    Act1Receipts,
    #[serde(rename = "act-2-freeze-frame")]
    Act2FreezeFrame,
    #[serde(rename = "act-3-survey")]
    Act3Survey,
    #[serde(rename = "act-4-coop")]
    Act4Coop,
    /// DER-78: was `act-5-over-under` (still read, never written).
    #[serde(rename = "act-5-goal-bingo", alias = "act-5-over-under")]
    Act5GoalBingo,
    #[serde(rename = "finale-awards")]
    FinaleAwards,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SoundboardClipId {
    Toot,
    MegaRip,
    Rimshot,
    Airhorn,
    Dramatic,
    Applause,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LobbyEmoteKind {
    Honk,
    Confetti,
    Toot,
    MegaRip,
    Tomato,
}

impl LobbyEmoteKind {
    pub fn cooldown(self) -> Duration {
        Duration::from_millis(match self {
            LobbyEmoteKind::Tomato => 2000,
            LobbyEmoteKind::Toot => 3000,
            LobbyEmoteKind::MegaRip => 5000,
            LobbyEmoteKind::Honk => 500,
            LobbyEmoteKind::Confetti => 1000,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientRole {
    Tv,
    Player,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyPlayer {
    pub member_id: String,
    pub name: String,
    pub is_guest: bool,
    pub avatar: AvatarConfig,
    pub connected: bool,
    pub connected_at: Option<String>,
    pub toot_cooldown_until_ms: i64,
    /// Which phone holds the seat (new on every change of hands). A kick names
    /// it, so a late kick never removes whoever took the seat since.
    pub occupant: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyRosterChoice {
    pub member_id: String,
    pub name: String,
    pub avatar: AvatarConfig,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbySnapshot {
    pub event_title: String,
    pub year: i32,
    pub phase: RoomPhase,
    pub paused: bool,
    pub tv_muted: bool,
    pub qr_snapped: bool,
    /// Bumped by every applied host room command (QR snap, kick, add guest,
    /// new join code). Each of those carries the `roomVersion` it was tapped
    /// against and is refused once the room moved on.
    pub room_version: u64,
    /// DER-180: bumped by every applied pause or resume. The host phone's
    /// Pause/Resume carries it (not `room_version`, so a pause never makes a
    /// pending Add Guest or New Join Code stale).
    #[serde(default)]
    pub pause_version: u64,
    pub join_url: String,
    pub players: Vec<LobbyPlayer>,
    pub roster_choices: Vec<LobbyRosterChoice>,
    /// The live show, spoiler-safe (no answer keys before a reveal).
    pub show_state: ShowStateSnapshot,
}

/// Accepted on `/ws/room` only. GM commands are not variants, so they fail to
/// parse and are answered with `invalid_message`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum RoomClientMessage {
    Hello {
        role: ClientRole,
    },
    JoinSeat {
        member_id: String,
        /// A random per-phone secret (`rr-play-device`), so the same
        /// phone can take its own seat back from the guest listener.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_key: Option<String>,
    },
    JoinGuest {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body_color: Option<ToyColorId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hat: Option<ToyHatId>,
        /// A guest phone coming back takes its own seat back while
        /// the seat grace holds it ([`show::SEAT_GRACE_MS`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        member_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_key: Option<String>,
    },
    LeaveSeat,
    Move {
        x: f64,
        y: f64,
    },
    Jump,
    Emote {
        kind: LobbyEmoteKind,
    },
    SwapHat {
        hat: ToyHatId,
    },
    Ping {
        ts: serde_json::Number,
    },
}

/// Accepted on `/ws/gm` only.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum GmClientMessage {
    /// `expect_version` (here and below): the snapshot's `roomVersion` the tap
    /// was made against; refused as `stale_version` once the room moved on.
    SetQrSnapped { snapped: bool, expect_version: u64 },
    SetPhase { phase: RoomPhase },
    SetPaused { paused: bool },
    SetTvMuted { muted: bool },
    UnstickAll,
    PlaySfx { clip: SoundboardClipId },
    /// `occupant`: the seat's `occupant` from the same snapshot.
    KickPlayer { member_id: String, occupant: u64, expect_version: u64 },
    AddGuest { name: String, expect_version: u64 },
    Ping { ts: serde_json::Number },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum RoomServerMessage {
    /// `rev`: room revision (see [`FrameGate`]); higher is newer.
    Snapshot { room: Box<LobbySnapshot>, rev: u64 },
    SeatAssigned { member_id: String, name: String, is_guest: bool },
    PlayerMove { member_id: String, x: f64, y: f64 },
    PlayerJump { member_id: String },
    PlayerEmote { member_id: String, name: String, kind: LobbyEmoteKind, cooldown_ms: u64 },
    PlayerHat { member_id: String, hat: ToyHatId },
    QrSnapped { snapped: bool, yeet: bool },
    UnstickAll,
    Sfx { clip: SoundboardClipId },
    Kicked { reason: String },
    CooldownRejected { kind: LobbyEmoteKind, remaining_ms: u64 },
    /// `mission_visit`: set on a rejected stage-1 action, echoing the
    /// `missionVisit` that move named, so a phone can drop an error about a
    /// stage-1 visit that is already over even when it lands before
    /// the reopened stage's frame.
    Error {
        code: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mission_visit: Option<u64>,
    },
    /// `ts` is echoed as sent: an integer stays an integer on the wire (#132
    /// round 1; an `f64` round trip came back 1 ULP off for large values).
    Pong { ts: serde_json::Number },
    /// Broadcast on every show change (spoiler-safe).
    ShowState { show: Box<ShowStateSnapshot>, rev: u64 },
    /// `/ws/gm` only: answer keys and live answers for the host.
    ShowHostCues { cues: Box<HostCues>, rev: u64 },
    /// DER-123: `/ws/host` only (the paired host phone): the open Feud board
    /// and Jeopardy response, so the host can judge from the couch. Never
    /// broadcast, never to a `/ws/room` socket.
    ShowHostKey { key: Box<HostKey>, rev: u64 },
    ShowReaction { member_id: String, name: String, reaction: ShowReaction, target_member_id: Option<String> },
    /// Direct to the answering socket.
    ShowAnswerAccepted { round_id: String, answer: AnswerView },
    /// DER-77: direct to the phone(s) of the member the open Personal
    /// Jeopardy clue is about (`category`/`row` name the square), so only
    /// they see "That's about you". Never broadcast.
    ShowJeopardySubject { round_id: String, category: usize, row: usize },
    /// DER-79: direct to a phone while Finish the Sentence is voting: the
    /// ballot entry that is its own ending ("Your entry"). Never broadcast.
    ShowSentenceMine { round_id: String, entry_id: String },
    ShowMemeHand { round_id: String, photos: Vec<crate::show::ShowMedia> },
    /// DER-109: direct to the phone(s) of a member an Act 3 survey-results
    /// round is about (the secret minority, a write-in's author, the family's
    /// voters): they sit `round_id` out. Never broadcast. `locked_in`: the
    /// phone tapped its decoy lock-in (`show-sit-out-lock-in`).
    ShowSittingOut { round_id: String, locked_in: bool },
    /// Direct to the phone of a seat it took after leaving another seat that
    /// held `round_id`'s ballot: it answers from the next round. Never broadcast.
    ShowJoinedLate { round_id: String },
}

impl RoomServerMessage {
    fn error(code: &str, message: impl Into<String>) -> Self {
        RoomServerMessage::Error {
            code: code.into(),
            message: message.into(),
            mission_visit: None,
        }
    }
}

pub const KICK_REASON_RECLAIMED: &str = "reclaimed";
pub const KICK_REASON_GM: &str = "Removed by Game Master";
/// Sent to every guest-listener socket when the GM rotates the join code.
pub const KICK_REASON_CODE_ROTATED: &str = "The join code changed. Scan the QR on the TV again";
/// DER-84: sent to a `/ws/host` socket whose pairing ended (Revoke on `/gm`,
/// another phone paired, or the server restarted).
/// DER-86: a GM device's pairing was revoked on the laptop.
pub const KICK_REASON_GM_DEVICE_REVOKED: &str = "This device is no longer paired for the Game Master. Pair it again from /gm on the laptop";
pub const KICK_REASON_HOST_REVOKED: &str = "This phone is no longer the host remote. Pair it again from /gm on the laptop";
/// A guest-listener join for a seat another phone holds.
pub const ERROR_SEAT_TAKEN: &str = "seat_taken";
/// A host room command tapped against an older `roomVersion`, or a kick
/// naming a phone that no longer holds the seat. The show's code, too.
pub const ERROR_STALE_ROOM: &str = "stale_version";

// ---------------------------------------------------------------------------
// Authoritative state
// ---------------------------------------------------------------------------

/// Which socket endpoint a connection came in on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Room,
    Gm,
    /// DER-84: the paired host phone's `/ws/host` (the host bar's live-show
    /// commands only; never host cues). DER-123: it does get [`HostKey`],
    /// the open Feud board and Jeopardy response, to judge with.
    Host,
}

/// Which listener a connection came in on. Guest sockets (the
/// tunnel-safe port, behind the join code) may not take a held seat without
/// its device key, and are closed when the join code rotates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listener {
    Gm,
    Guest,
}

/// What a connection's writer task should do next.
#[derive(Debug, Clone)]
pub enum Outbound {
    Msg(RoomServerMessage),
    /// Close the socket (after a `kicked` message).
    Close,
}

#[derive(Debug)]
struct Conn {
    channel: Channel,
    listener: Listener,
    tx: mpsc::UnboundedSender<Outbound>,
    /// Seat this connection currently owns (mirrors `Seat::active_conn_id`).
    seat: Option<String>,
    /// DER-84: the host pairing a `/ws/host` socket was admitted under.
    host_epoch: Option<u64>,
    /// DER-86: the paired GM device a `/ws/gm` socket belongs to (`None`: the laptop).
    gm_device: Option<u64>,
}

#[derive(Debug)]
struct Seat {
    name: String,
    is_guest: bool,
    /// Join order, for stable guest ordering.
    seq: u64,
    /// Guests have no store record, so their avatar lives here.
    guest_avatar: Option<AvatarConfig>,
    hat_override: Option<ToyHatId>,
    active_conn_id: Option<u64>,
    /// See [`LobbyPlayer::occupant`].
    occupant: u64,
    connected_at: Option<String>,
    cooldowns: HashMap<LobbyEmoteKind, Instant>,
    toot_until_ms: i64,
    /// The `deviceKey` of the latest claim (never broadcast).
    device_key: Option<String>,
    /// When a guest's phone dropped. The seat (and its show state)
    /// waits [`show::SEAT_GRACE_MS`] for the phone, then goes.
    dropped_at: Option<i64>,
}

#[derive(Debug, Default)]
pub struct LobbyState {
    show: ShowEngine,
    paused: bool,
    tv_muted: bool,
    qr_snapped: bool,
    seats: HashMap<String, Seat>,
    conns: HashMap<u64, Conn>,
    next_seq: u64,
    /// See [`LobbySnapshot::room_version`].
    room_version: u64,
    /// See [`LobbySnapshot::pause_version`].
    pause_version: u64,
    /// The last [`Seat::occupant`] handed out.
    next_occupant: u64,
    /// Bumped (under the lobby lock) for every full-state frame made.
    rev: AtomicU64,
    /// D-24: tests and the explorer drive time by hand (no waker tasks).
    manual_clock: Option<i64>,
    /// D-24: bumped every time the auto-reveal waker is re-armed; a waker
    /// from an older epoch wakes up, sees it was superseded, and does nothing.
    timer_epoch: AtomicU64,
    /// DER-86: media ids a public show frame has carried (so the room may
    /// load them from `/api/room/media/*`); nothing a round has not shown yet.
    shown_media: std::sync::Mutex<HashSet<String>>,
}

pub struct Lobby {
    pub state: Mutex<LobbyState>,
    pub tx: broadcast::Sender<RoomServerMessage>,
    next_conn_id: AtomicU64,
}

impl Default for Lobby {
    fn default() -> Self {
        Self::new()
    }
}

impl Lobby {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        Self {
            state: Mutex::new(LobbyState::default()),
            tx,
            next_conn_id: AtomicU64::new(1),
        }
    }
}

/// Copy of the store data a snapshot needs (taken before the lobby lock).
struct Roster {
    event_title: String,
    year: i32,
    members: Vec<(String, String, AvatarConfig)>,
}

fn display_name(m: &MemberRecord) -> String {
    m.nickname.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&m.name).to_string()
}

async fn roster(state: &AppState) -> Roster {
    let store = state.store.lock().await;
    Roster {
        event_title: store.settings.event_title.clone(),
        year: store.settings.year,
        members: store
            .members
            .iter()
            .map(|m| {
                // DER-86: room selfie URLs (`/api/room/selfie/*`, GM listener
                // only, no pairing): the TV and Wi-Fi phones load them too.
                let api = m.to_api(UrlScope::Room);
                (api.id, display_name(m), api.avatar)
            })
            .collect(),
    }
}

async fn roster_member(state: &AppState, member_id: &str) -> Option<String> {
    let store = state.store.lock().await;
    store.member(member_id).map(display_name)
}

impl LobbyState {
    /// A lobby whose show deals reproducible decks (tests and the explorer).
    pub fn with_show_seed(seed: u64) -> Self {
        LobbyState { show: ShowEngine::with_seed(seed), ..Default::default() }
    }

    /// D-24: a lobby whose clock only moves through [`advance_clock`], so the
    /// countdown and auto-reveal are reproducible (the explorer, unit tests).
    pub fn with_manual_clock(mut self, start_ms: i64) -> Self {
        self.manual_clock = Some(start_ms);
        self
    }

    fn now(&self) -> i64 {
        self.manual_clock.unwrap_or_else(now_ms)
    }

    fn rev(&self) -> u64 {
        self.rev.load(Ordering::Relaxed)
    }

    /// The `rev` for a frame being made now (callers hold the lobby lock).
    fn bump_rev(&self) -> u64 {
        self.rev.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn send(&self, conn_id: u64, msg: RoomServerMessage) {
        if let Some(c) = self.conns.get(&conn_id) {
            let _ = c.tx.send(Outbound::Msg(msg));
        }
    }

    /// Whether a host room command tapped against `expect` is stale (the room
    /// moved on since); if so `conn_id` is told and the caller applies nothing.
    /// Checked in the critical section that then applies the command.
    fn room_stale(&self, conn_id: u64, expect: u64) -> bool {
        if expect == self.room_version {
            return false;
        }
        self.send(conn_id, RoomServerMessage::error(ERROR_STALE_ROOM, "The room already moved on (double tap?)"));
        true
    }

    /// DER-180: [`Self::room_stale`] for the host phone's Pause/Resume, against
    /// [`LobbySnapshot::pause_version`].
    fn pause_stale(&self, conn_id: u64, expect: u64) -> bool {
        if expect == self.pause_version {
            return false;
        }
        self.send(conn_id, RoomServerMessage::error(ERROR_STALE_ROOM, "The room was already paused or resumed (double tap?)"));
        true
    }

    /// Host cues go to `/ws/gm` connections ONLY (spoiler safety).
    /// DER-77: tells the open Jeopardy clue's subject (only them) it is about them.
    fn send_jeopardy_subject(&self) {
        let seats = self.seat_refs();
        for c in self.conns.values().filter(|c| c.channel == Channel::Room) {
            if let Some((round_id, photos)) = c.seat.as_deref().and_then(|id| self.show.meme_hand(id)) {
                // A dealt photo must load on the join-code listener even before the public vote.
                self.shown_media.lock().unwrap_or_else(|e| e.into_inner()).extend(photos.iter().map(|m| m.media_id.clone()));
                let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowMemeHand { round_id, photos }));
            }
        }
        // DER-79: each writer's own ballot entry, to that writer only.
        for (seat, round_id, entry_id) in self.show.sentence_mine(&seats) {
            for c in self.conns.values().filter(|c| c.channel == Channel::Room && c.seat.as_deref() == Some(seat.as_str())) {
                let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowSentenceMine { round_id: round_id.clone(), entry_id: entry_id.clone() }));
            }
        }
        // DER-109: each seat sitting out the open survey-results round, to that seat only.
        for (seat, round_id) in self.show.sitting_out(&seats) {
            let locked_in = self.show.sat_out_locked_in(&seat);
            for c in self.conns.values().filter(|c| c.channel == Channel::Room && c.seat.as_deref() == Some(seat.as_str())) {
                let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowSittingOut { round_id: round_id.clone(), locked_in }));
            }
        }
        // ... and each seat whose phone left another seat holding this round's ballot.
        for (seat, round_id) in self.show.joined_late(&seats) {
            for c in self.conns.values().filter(|c| c.channel == Channel::Room && c.seat.as_deref() == Some(seat.as_str())) {
                let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowJoinedLate { round_id: round_id.clone() }));
            }
        }
        // ... and, while the round hides who answered, each guesser's own lock-in.
        for (seat, round_id) in self.show.secret_ballots(&seats) {
            let Some(answer) = self.show.answer_of(&round_id, &seat) else { continue };
            for c in self.conns.values().filter(|c| c.channel == Channel::Room && c.seat.as_deref() == Some(seat.as_str())) {
                let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowAnswerAccepted { round_id: round_id.clone(), answer: answer.clone() }));
            }
        }
        let Some((seat, round_id, category, row)) = self.show.jeopardy_subject(&seats) else { return };
        for c in self.conns.values().filter(|c| c.channel == Channel::Room && c.seat.as_deref() == Some(seat.as_str())) {
            let _ = c.tx.send(Outbound::Msg(RoomServerMessage::ShowJeopardySubject { round_id: round_id.clone(), category, row }));
        }
    }

    /// The GM's cues to every `/ws/gm` socket and (DER-123) their judging
    /// slice, [`HostKey`], to the paired host phone's `/ws/host` socket.
    fn send_host_cues(&self) {
        let cues = Box::new(self.show.host_cues());
        let key = Box::new(HostKey::from_cues(&cues));
        let rev = self.bump_rev();
        for c in self.conns.values() {
            let msg = match c.channel {
                Channel::Gm => RoomServerMessage::ShowHostCues { cues: cues.clone(), rev },
                Channel::Host => RoomServerMessage::ShowHostKey { key: key.clone(), rev },
                Channel::Room => continue,
            };
            let _ = c.tx.send(Outbound::Msg(msg));
        }
    }

    /// Connected seats in join order.
    fn seat_refs(&self) -> Vec<SeatRef> {
        let mut seated: Vec<(&String, &Seat)> = self.seats.iter().filter(|(_, s)| s.active_conn_id.is_some()).collect();
        seated.sort_by_key(|(_, s)| s.seq);
        seated.into_iter().map(|(id, s)| SeatRef { id: id.clone(), name: s.name.clone() }).collect()
    }

    fn seat_ref(&self, member_id: &str) -> SeatRef {
        SeatRef { id: member_id.to_string(), name: self.seats.get(member_id).map(|s| s.name.clone()).unwrap_or_default() }
    }

    /// Tells `conn_id` why and closes it, revoking it NOW: it leaves `conns`
    /// in this critical section, so any frame it already sent finds no
    /// connection and is refused (no re-claim, no answer). Its writer still
    /// delivers the queued `kicked` + close, then sees the queue end.
    fn kick_conn(&mut self, conn_id: u64, reason: &str) {
        if let Some(c) = self.conns.remove(&conn_id) {
            let _ = c.tx.send(Outbound::Msg(RoomServerMessage::Kicked { reason: reason.into() }));
            let _ = c.tx.send(Outbound::Close);
        }
    }

    /// Detaches `member_id` from whoever owns it: guests are removed (with
    /// their open-round ballot, so guest churn stays bounded by `MAX_GUESTS`),
    /// roster seats stay listed as disconnected. Callers broadcast a snapshot.
    fn vacate(&mut self, member_id: &str) {
        let Some(seat) = self.seats.get_mut(member_id) else { return };
        let device_key = seat.device_key.clone();
        self.show.seat_left(member_id, device_key.as_deref());
        let Some(seat) = self.seats.get_mut(member_id) else { return };
        if let Some(owner) = seat.active_conn_id.take() {
            if let Some(c) = self.conns.get_mut(&owner) {
                if c.seat.as_deref() == Some(member_id) {
                    c.seat = None;
                }
            }
        }
        seat.connected_at = None;
        if seat.is_guest {
            if let Some(Seat { name, guest_avatar: Some(mut avatar), hat_override, .. }) = self.seats.remove(member_id) {
                if let Some(h) = hat_override {
                    avatar.hat = h;
                }
                self.show.remember_departed(member_id, RevealMember { name, avatar });
            }
            if self.show.forget_seat(member_id) != Outcome::Unchanged {
                self.send_host_cues();
            }
        }
    }

    /// A phone dropped. A roster seat just shows as disconnected; a
    /// guest seat keeps its place (and its show state) for the seat grace.
    fn drop_conn(&mut self, member_id: &str) {
        let now = self.now();
        let Some(seat) = self.seats.get_mut(member_id) else { return };
        if !seat.is_guest {
            self.vacate(member_id);
            return;
        }
        seat.active_conn_id = None;
        seat.connected_at = None;
        seat.dropped_at = Some(now);
    }

    /// Removes guest seats whose phone has been gone past the seat grace.
    /// `true` if any went.
    fn expire_guests(&mut self) -> bool {
        let now = self.now();
        let gone: Vec<String> = self
            .seats
            .iter()
            .filter(|(_, s)| s.is_guest && s.active_conn_id.is_none() && s.dropped_at.is_some_and(|t| now.saturating_sub(t) >= show::SEAT_GRACE_MS))
            .map(|(id, _)| id.clone())
            .collect();
        for id in &gone {
            self.vacate(id);
        }
        !gone.is_empty()
    }

    /// Gives `member_id` to `conn_id`, superseding any previous owner.
    fn claim(&mut self, conn_id: u64, member_id: &str) {
        let previous = self.conns.get(&conn_id).and_then(|c| c.seat.clone());
        if let Some(prev) = previous.filter(|p| p != member_id) {
            self.vacate(&prev);
        }
        let Some(seat) = self.seats.get_mut(member_id) else { return };
        seat.dropped_at = None;
        let old_owner = seat.active_conn_id.replace(conn_id);
        if old_owner != Some(conn_id) {
            seat.connected_at = Some(now_iso());
            self.next_occupant += 1;
            seat.occupant = self.next_occupant;
        }
        if let Some(old) = old_owner.filter(|o| *o != conn_id) {
            self.kick_conn(old, KICK_REASON_RECLAIMED);
        }
        if let Some(c) = self.conns.get_mut(&conn_id) {
            c.seat = Some(member_id.to_string());
        }
    }

    fn new_seat(&mut self, name: String, is_guest: bool, guest_avatar: Option<AvatarConfig>) -> Seat {
        self.next_seq += 1;
        Seat {
            name,
            is_guest,
            seq: self.next_seq,
            guest_avatar,
            hat_override: None,
            active_conn_id: None,
            occupant: 0,
            connected_at: None,
            cooldowns: HashMap::new(),
            toot_until_ms: 0,
            device_key: None,
            dropped_at: None,
        }
    }

    fn guest_count(&self) -> usize {
        self.seats.values().filter(|s| s.is_guest).count()
    }

    fn add_guest(&mut self, name: String, body_color: Option<ToyColorId>, hat: Option<ToyHatId>) -> Result<String, RoomServerMessage> {
        if self.guest_count() >= MAX_GUESTS {
            // A held seat (a phone that dropped, inside the seat grace) never
            // keeps a guest at the door out: the one gone longest makes room.
            let held = self.seats.iter().filter(|(_, s)| s.is_guest && s.active_conn_id.is_none()).filter_map(|(id, s)| s.dropped_at.map(|t| (t, id.clone()))).min();
            if let Some((_, id)) = held {
                self.vacate(&id);
            }
        }
        if self.guest_count() >= MAX_GUESTS {
            return Err(RoomServerMessage::error("guest_limit", format!("The room already has {MAX_GUESTS} guests")));
        }
        let n = self.next_seq as usize;
        let avatar = AvatarConfig {
            body_color: body_color.unwrap_or(ToyColorId::ALL[n % ToyColorId::ALL.len()]),
            hat: hat.unwrap_or(ToyHatId::Party),
            selfie_url: None,
            crop_center: None,
            skin_tone: None,
            hair_style: None,
            hair_color: None,
        };
        let id = format!("guest-{}", uuid::Uuid::new_v4());
        let seat = self.new_seat(name, true, Some(avatar));
        self.seats.insert(id.clone(), seat);
        Ok(id)
    }

    fn snapshot(&self, roster: &Roster, join_url: &str) -> LobbySnapshot {
        let live = |id: &str| self.seats.get(id).is_some_and(|s| s.active_conn_id.is_some());
        let player = |id: &str, seat: &Seat, base: &AvatarConfig| {
            let mut avatar = base.clone();
            if let Some(h) = seat.hat_override {
                avatar.hat = h;
            }
            LobbyPlayer {
                member_id: id.to_string(),
                name: seat.name.clone(),
                is_guest: seat.is_guest,
                avatar,
                connected: seat.active_conn_id.is_some(),
                connected_at: seat.connected_at.clone(),
                toot_cooldown_until_ms: seat.toot_until_ms,
                occupant: seat.occupant,
            }
        };
        let mut players: Vec<LobbyPlayer> = roster
            .members
            .iter()
            .filter_map(|(id, name, avatar)| {
                self.seats.get(id).filter(|s| !s.is_guest).map(|s| {
                    let mut p = player(id, s, avatar);
                    p.name = name.clone();
                    p
                })
            })
            .collect();
        let mut guests: Vec<(&String, &Seat)> = self.seats.iter().filter(|(_, s)| s.is_guest).collect();
        guests.sort_by_key(|(_, s)| s.seq);
        for (id, s) in guests {
            if let Some(a) = &s.guest_avatar {
                players.push(player(id, s, a));
            }
        }
        LobbySnapshot {
            event_title: roster.event_title.clone(),
            year: roster.year,
            phase: self.show.room_phase(),
            paused: self.paused,
            tv_muted: self.tv_muted,
            qr_snapped: self.qr_snapped,
            room_version: self.room_version,
            pause_version: self.pause_version,
            join_url: join_url.to_string(),
            players,
            roster_choices: roster
                .members
                .iter()
                .map(|(id, name, avatar)| {
                    let mut avatar = avatar.clone();
                    if let Some(h) = self.seats.get(id).and_then(|s| s.hat_override) {
                        avatar.hat = h;
                    }
                    LobbyRosterChoice {
                        member_id: id.clone(),
                        name: name.clone(),
                        avatar,
                        connected: live(id),
                    }
                })
                .collect(),
            show_state: self.public_show(),
        }
    }

    /// The public show state, its media noted as shown (DER-86).
    fn public_show(&self) -> ShowStateSnapshot {
        let snap = self.show.public_snapshot_at(self.now());
        if let Ok(v) = serde_json::to_value(&snap) {
            let mut shown = self.shown_media.lock().unwrap_or_else(|e| e.into_inner());
            note_media_ids(&v, &mut shown);
        }
        snap
    }
}

/// Every `mediaId` of a show media object (`{mediaId, url, ...}`) in `v`.
fn note_media_ids(v: &serde_json::Value, out: &mut HashSet<String>) {
    match v {
        serde_json::Value::Object(m) => {
            if let (Some(serde_json::Value::String(id)), Some(_)) = (m.get("mediaId"), m.get("url")) {
                out.insert(id.clone());
            }
            m.values().for_each(|x| note_media_ids(x, out));
        }
        serde_json::Value::Array(a) => a.iter().for_each(|x| note_media_ids(x, out)),
        _ => {}
    }
}

/// The URL the TV QR encodes. With a public base it is the guest
/// listener's `/play` plus the room code, never a loopback or LAN address;
/// otherwise the LAN GM listener's `/play`.
pub fn join_url(state: &AppState) -> String {
    // A self-probed quick tunnel wins; while it is down, the static
    // public base or the LAN URL (never an unprobed tunnel URL).
    match &state.live_public_base() {
        Some(base) => format!("{base}/play?room={}", state.join.code()),
        None => format!("{}/play", state.config.lan_app_base_url),
    }
}

fn broadcast(state: &AppState, msg: RoomServerMessage) {
    // No receivers is fine (nobody connected yet).
    let _ = state.lobby.tx.send(msg);
}

fn broadcast_show(state: &AppState, lobby: &LobbyState) {
    broadcast(state, RoomServerMessage::ShowState { show: Box::new(lobby.public_show()), rev: lobby.bump_rev() });
    lobby.send_host_cues();
    lobby.send_jeopardy_subject();
    arm_waker(state, lobby);
}

/// D-24: (re)schedules the one auto-reveal waker for the current show state.
/// Every public show change lands here, so any pending waker is superseded
/// (epoch bump): a GM reveal/skip/jump/reset, pause or extend cancels it.
fn arm_waker(state: &AppState, lobby: &LobbyState) {
    let epoch = lobby.timer_epoch.fetch_add(1, Ordering::Relaxed) + 1;
    if lobby.manual_clock.is_some() {
        return;
    }
    let Some(due) = lobby.show.next_wake_ms() else { return };
    let wait = Duration::from_millis(u64::try_from(due.saturating_sub(lobby.now())).unwrap_or(0));
    let version = lobby.show.version();
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(wait).await;
        fire_timer(&state, Some(epoch), version).await;
    });
}

/// A waker woke (or the manual clock moved): reveals if the countdown or the
/// all-in beat is due. `epoch` `None` = the manual clock (always current).
async fn fire_timer(state: &AppState, epoch: Option<u64>, version: u64) -> Outcome {
    let mut l = state.lobby.state.lock().await;
    if epoch.is_some_and(|e| e != l.timer_epoch.load(Ordering::Relaxed)) {
        return Outcome::Unchanged;
    }
    let seats = l.seat_refs();
    let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
    let out = l.show.tick(Some(version), &ctx);
    match out {
        Outcome::Changed => broadcast_show(state, &l),
        // Woke a hair early (sleep vs wall clock): sleep again for the rest.
        _ if epoch.is_some() && l.show.version() == version => arm_waker(state, &l),
        _ => {}
    }
    out
}

fn settle_seats(state: &AppState, l: &mut LobbyState) {
    let seats = l.seat_refs();
    let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
    if l.show.seats_changed(&ctx) == Outcome::Changed {
        broadcast_show(state, l);
    }
    settle_all_in(state, l);
}

/// D-24: arms the "Everyone's in!" beat when the seats still connected have
/// all answered (after an answer, a departure, or a seat switch).
fn settle_all_in(state: &AppState, l: &mut LobbyState) {
    let seats = l.seat_refs();
    let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
    if l.show.arm_all_in(&ctx) == Outcome::Changed {
        broadcast_show(state, l);
    }
}

/// D-24: moves a manual clock (see [`LobbyState::with_manual_clock`]) forward
/// and fires the auto-reveal if it fell due. A no-op on the system clock.
pub async fn advance_clock(state: &AppState, ms: u64) -> Outcome {
    let version = {
        let mut l = state.lobby.state.lock().await;
        let Some(now) = l.manual_clock else { return Outcome::Unchanged };
        l.manual_clock = Some(now.saturating_add(i64::try_from(ms).unwrap_or(i64::MAX)));
        l.show.version()
    };
    expire_guests(state).await;
    fire_timer(state, None, version).await
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn broadcast_snapshot(state: &AppState, lobby: &LobbyState, roster: &Roster) {
    broadcast(
        state,
        RoomServerMessage::Snapshot {
            room: Box::new(lobby.snapshot(roster, &join_url(state))),
            rev: lobby.bump_rev(),
        },
    );
}

/// The live public base changed (quick tunnel up, down or moved):
/// every socket gets a snapshot with the new `joinUrl`, so the TV QR flips.
pub async fn republish_join_url(state: &AppState) {
    let roster = roster(state).await;
    let l = state.lobby.state.lock().await;
    broadcast_snapshot(state, &l, &roster);
}

// ---------------------------------------------------------------------------
// Engine API (used by the socket tasks, tests and the verification explorer)
// ---------------------------------------------------------------------------

/// Registers a new connection and returns its id plus its direct-message queue.
pub async fn register(state: &AppState, channel: Channel) -> (u64, mpsc::UnboundedReceiver<Outbound>) {
    register_on(state, channel, Listener::Gm).await
}

/// [`register`] for a socket that came in on `listener`.
pub async fn register_on(state: &AppState, channel: Channel, listener: Listener) -> (u64, mpsc::UnboundedReceiver<Outbound>) {
    let id = state.lobby.next_conn_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::unbounded_channel();
    state.lobby.state.lock().await.conns.insert(id, Conn { channel, listener, tx, seat: None, host_epoch: None, gm_device: None });
    (id, rx)
}

/// Rotates the room join code. In ONE lobby critical section the code
/// changes and every guest-listener socket is told why, closed and revoked
/// (its seat vacated), so no socket admitted with the old code stays in the
/// room. The TV gets the new `joinUrl` in the same snapshot.
/// Tests and the explorer only: no tap to go stale (every GM tap goes through
/// [`rotate_join_code_as`] or the host phone's `rotate-join-code`).
pub async fn rotate_join_code(state: &AppState) -> String {
    let roster = roster(state).await;
    let mut l = state.lobby.state.lock().await;
    rotate_locked(state, &mut l, &roster)
}

/// Why `POST /api/gm/room-code/rotate` changed nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RotateRefusal {
    /// The paired GM device's pairing ended.
    Unpaired,
    /// Tapped against an older `roomVersion` (the code already changed, or
    /// the room moved on): a second New Join Code never drops the phones that
    /// rejoined with the first.
    Stale,
}

/// [`rotate_join_code`] from `POST /api/gm/room-code/rotate`: for a paired GM
/// device (`device`), refused unless its pairing is still live, and for anyone
/// unless `expect_version` is the room's version, both checked under the lock
/// that rotates, the lock Revoke ends a pairing under. The new code and room version.
pub async fn rotate_join_code_as(state: &AppState, device: Option<u64>, expect_version: u64) -> Result<(String, u64), RotateRefusal> {
    let roster = roster(state).await;
    let mut l = state.lobby.state.lock().await;
    if device.is_some_and(|d| !state.gm_devices.is_paired(d)) {
        return Err(RotateRefusal::Unpaired);
    }
    if l.room_version != expect_version {
        return Err(RotateRefusal::Stale);
    }
    let code = rotate_locked(state, &mut l, &roster);
    Ok((code, l.room_version))
}

/// The room's current [`LobbySnapshot::room_version`].
pub async fn room_version(state: &AppState) -> u64 {
    state.lobby.state.lock().await.room_version
}

/// The join code and the [`LobbySnapshot::room_version`] it belongs to, read
/// under the lobby lock that every rotation holds, so a New Join Code made
/// against this code carries the version that goes with it.
pub async fn join_code_and_version(state: &AppState) -> (String, u64) {
    let l = state.lobby.state.lock().await;
    (state.join.code(), l.room_version)
}

/// The body of [`rotate_join_code_as`], for a caller already admitted under the lobby lock.
fn rotate_locked(state: &AppState, l: &mut LobbyState, roster: &Roster) -> String {
    let code = state.join.rotate();
    l.room_version += 1;
    let mut guests: Vec<u64> = l.conns.iter().filter(|(_, c)| c.listener == Listener::Guest).map(|(id, _)| *id).collect();
    guests.sort_unstable();
    for id in guests {
        let seat = owned_seat(&l, id);
        l.kick_conn(id, KICK_REASON_CODE_ROTATED);
        if let Some(seat) = seat {
            l.vacate(&seat);
        }
    }
    broadcast_snapshot(state, l, roster);
    settle_seats(state, l);
    code
}

pub async fn snapshot(state: &AppState) -> LobbySnapshot {
    let roster = roster(state).await;
    let mut l = state.lobby.state.lock().await;
    l.show.configure(&state.config.timers);
    l.snapshot(&roster, &join_url(state))
}

/// Registers a socket and, in the SAME critical section, builds its opening
/// frames (snapshot, plus host cues on `/ws/gm`) at the current `rev`: no
/// frame made before them can be queued for this connection afterwards.
///
/// A guest socket carries the join-code `epoch` it was admitted under; if the
/// GM rotated the code since, it is refused here (`None`), under the same lock
/// [`rotate_join_code`] holds, so it can never slip in after a rotation.
pub async fn connect(
    state: &AppState,
    channel: Channel,
    guest_epoch: Option<u64>,
) -> Option<(u64, mpsc::UnboundedReceiver<Outbound>, Vec<RoomServerMessage>)> {
    connect_as(state, channel, guest_epoch, None, None).await
}

/// DER-84: [`connect`] for the paired host phone's `/ws/host`, admitted under
/// pairing `host_epoch`; refused (`None`) once that pairing ended, under the
/// same lock [`change_host_pairing`] takes, so a revoked phone never slips in.
pub async fn connect_host(state: &AppState, host_epoch: u64) -> Option<(u64, mpsc::UnboundedReceiver<Outbound>, Vec<RoomServerMessage>)> {
    connect_as(state, Channel::Host, None, Some(host_epoch), None).await
}

async fn connect_as(
    state: &AppState,
    channel: Channel,
    guest_epoch: Option<u64>,
    host_epoch: Option<u64>,
    gm_device: Option<u64>,
) -> Option<(u64, mpsc::UnboundedReceiver<Outbound>, Vec<RoomServerMessage>)> {
    let roster = roster(state).await;
    let id = state.lobby.next_conn_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::unbounded_channel();
    let mut l = state.lobby.state.lock().await;
    if guest_epoch.is_some_and(|e| e != state.join.epoch()) {
        return None;
    }
    if channel == Channel::Host && !host_epoch.is_some_and(|e| state.host.is_current(e)) {
        return None;
    }
    // DER-86: under the same lock `close_gm_device_sockets` takes.
    if gm_device.is_some_and(|d| !state.gm_devices.is_paired(d)) {
        return None;
    }
    let listener = if guest_epoch.is_some() { Listener::Guest } else { Listener::Gm };
    l.conns.insert(id, Conn { channel, listener, tx, seat: None, host_epoch, gm_device });
    // D-29: `autoAdvance` reports `RR_REVEAL_ADVANCE_MS=0` from the first frame.
    l.show.configure(&state.config.timers);
    let rev = l.rev();
    let mut first = vec![RoomServerMessage::Snapshot { room: Box::new(l.snapshot(&roster, &join_url(state))), rev }];
    match channel {
        Channel::Gm => first.push(RoomServerMessage::ShowHostCues { cues: Box::new(l.show.host_cues()), rev }),
        Channel::Host => first.push(RoomServerMessage::ShowHostKey { key: Box::new(l.show.host_key()), rev }),
        Channel::Room => {}
    }
    Some((id, rx, first))
}

/// The show state exactly as any socket would receive it now. #112: every
/// socket (TV, phone, GM) gets the same public state; nothing in Act 4 is
/// private any more, so `_conn_id` changes nothing (kept for the explorer).
pub async fn show_state_for(state: &AppState, _conn_id: u64) -> ShowStateSnapshot {
    let l = state.lobby.state.lock().await;
    l.public_show()
}

/// Lag resync for `conn_id`: a full snapshot of the current state at the
/// current `rev`, or `None` once the socket is revoked (kicked, or closed by
/// a join-code rotation). Public so tests can drive the writer's lag path.
pub async fn lag_resync(state: &AppState, conn_id: u64) -> Option<RoomServerMessage> {
    let roster = roster(state).await;
    let l = state.lobby.state.lock().await;
    // Revocation removes the conn in the same critical section that queues
    // its kick, so checking under this lock is race-free.
    if !l.conns.contains_key(&conn_id) {
        return None;
    }
    Some(RoomServerMessage::Snapshot { room: Box::new(l.snapshot(&roster, &join_url(state))), rev: l.rev() })
}

#[derive(Debug, Default)]
pub struct FrameGate {
    state: Option<u64>,
    cues: Option<u64>,
}

impl FrameGate {
    /// `fresh`: built from the current state just now (always sent).
    pub fn admit(&mut self, msg: &RoomServerMessage, fresh: bool) -> bool {
        let (slot, rev) = match msg {
            RoomServerMessage::Snapshot { rev, .. } | RoomServerMessage::ShowState { rev, .. } => (&mut self.state, *rev),
            RoomServerMessage::ShowHostCues { rev, .. } | RoomServerMessage::ShowHostKey { rev, .. } => (&mut self.cues, *rev),
            _ => return true,
        };
        if !fresh && slot.is_some_and(|last| rev <= last) {
            return false;
        }
        *slot = Some(slot.map_or(rev, |last| last.max(rev)));
        true
    }
}

/// Ownership view for invariant checks: `(member_id, active_conn_id)` per seat
/// and `(conn_id, seat)` per live connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ownership {
    pub seats: Vec<(String, Option<u64>)>,
    pub conns: Vec<(u64, Option<String>)>,
}

pub async fn ownership(state: &AppState) -> Ownership {
    let l = state.lobby.state.lock().await;
    let mut seats: Vec<_> = l.seats.iter().map(|(k, s)| (k.clone(), s.active_conn_id)).collect();
    seats.sort();
    let mut conns: Vec<_> = l.conns.iter().map(|(k, c)| (*k, c.seat.clone())).collect();
    conns.sort();
    Ownership { seats, conns }
}

/// GM-only cues for the current show state (answer keys included).
pub async fn host_cues(state: &AppState) -> HostCues {
    state.lobby.state.lock().await.show.host_cues()
}

pub(crate) fn saved_jeopardy(store: &crate::store::Store) -> Option<crate::jeopardy_board::Board> {
    let bytes = std::fs::read(store.dir().join(crate::jeopardy_board::FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Copies what the show deck needs from the store (the store lock is released
/// before the lobby lock is taken), plus the optional `bingo.json`.
pub async fn deck_source(state: &AppState) -> DeckSource {
    use crate::model::{MediaKind, SubmissionStatus};
    use sha2::{Digest, Sha256};
    use std::fmt::Write;
    let (mut src, files) = {
        let store = state.store.lock().await;
        let files: Vec<_> = store.media.iter()
            .filter(|m| m.kind == MediaKind::Photo && m.status != SubmissionStatus::Rejected)
            .map(|m| (m.id.clone(), store.member_dir(&m.member_id).join(&m.file_name)))
            .collect();
        let mut src = DeckSource {
            members: store.members.iter().map(|m| (m.id.clone(), display_name(m))).collect(),
            // Jeopardy blanks the display name above plus this alternate name.
            nicknames: store.members.iter().filter(|m| m.nickname.is_some()).map(|m| (m.id.clone(), m.name.clone())).collect(),
            // DER-86: room media URLs; `/api/room/media/*` serves one only
            // after a public show frame or the scrapbook has carried it.
            media: store.media.iter().map(|m| m.to_api(UrlScope::Room)).collect(),
            media_hashes: Default::default(),
            prompts: store.prompts.clone(),
            survey_questions: store.survey_questions.clone(),
            survey_answers: store.survey_answers.clone(),
            chat_stats: store.chat_stats.clone(),
            bingo: vec![],
            feud: store.feud.clone(),
            spice: store.settings.spice,
            jeopardy: None,
            feud_boards: store.feud_boards.show_boards(store.settings.spice).into_iter()
                .filter(|b| b.source != crate::feud_boards::FeudBoardSource::Builtin).collect(),
            sentence_starters: store.sentence_starters.show_starters(store.settings.spice).into_iter()
                .filter(|s| s.source != crate::sentence_starters::StarterSource::Builtin).collect(),
        };
        src.jeopardy = saved_jeopardy(&store).and_then(|board| board.validate(&src.members, &src.media, &src.prompts).ok());
        (src, files)
    };
    // Read one file at a time, after dropping the store guard and before taking the room lock.
    for (id, path) in files {
        if let Ok(bytes) = tokio::fs::read(path).await {
            let mut hex = String::with_capacity(64);
            for byte in Sha256::digest(bytes) {
                write!(&mut hex, "{byte:02x}").expect("write to String");
            }
            src.media_hashes.insert(id, hex);
        }
    }
    if let Ok(bytes) = tokio::fs::read(state.config.data_dir.join(show::BINGO_FILE)).await {
        src.bingo = show::parse_bingo(&bytes);
    }
    src
}

fn show_error(e: &ShowError, mission_visit: Option<u64>) -> RoomServerMessage {
    RoomServerMessage::Error { code: e.code().into(), message: e.message(), mission_visit }
}

/// A player's `show-*` frame on `/ws/room` (answers, co-op input, reactions).
/// These never change the show's phase, step, version or scores.
pub async fn show_room_message(state: &AppState, conn_id: u64, cmd: ShowRoomCommand) {
    let mut l = state.lobby.state.lock().await;
    let Some(member_id) = owned_seat(&l, conn_id) else {
        l.send(conn_id, RoomServerMessage::error("not_seated", "Join a seat first"));
        return;
    };
    let me = l.seat_ref(&member_id);
    // A refused stage-1 action names the visit it was made in (D-30), so the phone can tell
    // an error about an earlier visit from one about the stage it is looking at.
    let move_visit = match &cmd {
        ShowRoomCommand::ShowCoopInput { mission_visit, .. } => *mission_visit,
        _ => None,
    };
    let meme_pick = matches!(cmd, ShowRoomCommand::ShowMemePick { .. });
    let result = match cmd {
        ShowRoomCommand::ShowReact { reaction } => {
            if let Some(ev) = l.show.react(&me, reaction, now_ms()) {
                let tallied = ev.target_member_id.is_some();
                broadcast(
                    state,
                    RoomServerMessage::ShowReaction { member_id: me.id, name: me.name, reaction: ev.reaction, target_member_id: ev.target_member_id },
                );
                if tallied {
                    broadcast_show(state, &l);
                }
            }
            return;
        }
        ShowRoomCommand::ShowSubmitAnswer { round_id, choice_id, text, day_of_year } => {
            let mut r = l.show.submit_answer(&me, &round_id, AnswerInput { choice_id, text, day_of_year });
            if r.is_ok() {
                if let Some(answer) = l.show.answer_of(&round_id, &me.id) {
                    l.send(conn_id, RoomServerMessage::ShowAnswerAccepted { round_id, answer });
                }
                // D-24: the last connected seat just answered -> "Everyone's in!".
                let seats = l.seat_refs();
                let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
                if l.show.arm_all_in(&ctx) == Outcome::Changed {
                    r = Ok(Outcome::Changed);
                }
            }
            r
        }
        ShowRoomCommand::ShowSitOutLockIn { round_id } => {
            let mut r = l.show.sit_out_lock_in(&me, &round_id);
            if r.is_ok() {
                l.send(conn_id, RoomServerMessage::ShowSittingOut { round_id, locked_in: true });
                // Counts toward the all-in beat exactly like a guesser's answer.
                let seats = l.seat_refs();
                let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
                if l.show.arm_all_in(&ctx) == Outcome::Changed {
                    r = Ok(Outcome::Changed);
                }
            }
            r
        }
        ShowRoomCommand::ShowCoopInput { stage, control_id, value, mission_visit, attempt } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            l.show.coop_input(&me, stage, &control_id, value, mission_visit, attempt, &ctx)
        }
        ShowRoomCommand::ShowPlayMode { simple } => Ok(l.show.set_play_mode(&me.id, simple)),
        ShowRoomCommand::ShowFeudBuzz { round_id } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            l.show.feud_buzz(&me, &round_id, &ctx)
        }
        ShowRoomCommand::ShowJeopardyPlayerPick { round_id, category, row } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            l.show.jeopardy_player_pick(&me, &round_id, category, row, &ctx)
        }
        ShowRoomCommand::ShowJeopardyBuzz { round_id, clue_seq } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            l.show.jeopardy_buzz(&me, &round_id, clue_seq, &ctx)
        }
        ShowRoomCommand::ShowMemePick { round_id, media_id } | ShowRoomCommand::ShowMemeVote { round_id, entry_id: media_id } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            let r = if meme_pick {
                l.show.meme_pick(&me, &round_id, &media_id, &ctx)
            } else {
                l.show.meme_vote(&me, &round_id, &media_id, &ctx)
            };
            if r.is_ok() {
                l.send(conn_id, RoomServerMessage::ShowAnswerAccepted { round_id, answer: AnswerView::Choice { choice_id: media_id } });
            }
            r
        }
        ShowRoomCommand::ShowSentenceSubmit { round_id, text } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            let r = l.show.sentence_submit(&me, &round_id, &text, &ctx);
            if r.is_ok() {
                if let Some(answer) = l.show.answer_of(&round_id, &me.id) {
                    l.send(conn_id, RoomServerMessage::ShowAnswerAccepted { round_id, answer });
                }
            }
            r
        }
        ShowRoomCommand::ShowSentenceVote { round_id, entry_id } => {
            let seats = l.seat_refs();
            let ctx = ShowCtx { seats: &seats, now_ms: l.now(), timers: state.config.timers };
            let r = l.show.sentence_vote(&me, &round_id, &entry_id, &ctx);
            if r.is_ok() {
                if let Some(answer) = l.show.answer_of(&round_id, &me.id) {
                    l.send(conn_id, RoomServerMessage::ShowAnswerAccepted { round_id, answer });
                }
            }
            r
        }
    };
    match result {
        Ok(Outcome::Changed) => broadcast_show(state, &l),
        // A replaced answer: the room's view is unchanged, so only the GM hears of it.
        Ok(Outcome::HostCuesOnly) => l.send_host_cues(),
        Ok(Outcome::Unchanged) => {}
        Err(e) => l.send(conn_id, show_error(&e, move_visit)),
    }
}

/// A host `show-*` command on `/ws/gm`. Returns whether the show changed.
/// Admitted by [`admit_gm`] in [`run_show_command`], under the lock that applies it.
pub async fn show_gm_message(state: &AppState, conn_id: u64, cmd: ShowGmCommand) -> Result<Outcome, ShowError> {
    run_show_command(state, conn_id, cmd, None).await
}

/// DER-84: a host-bar command from the paired phone's `/ws/host`. Only the
/// whitelisted [`HostCommand`]s parse at all; this also re-checks, per frame,
/// that the socket's pairing is still the live one (a revoked or replaced
/// phone is closed instead), then runs the GM's own show path, which checks
/// the pairing again (and Start's lobby rule, and DER-180's pinned version)
/// under the lock that applies it.
pub async fn host_message(state: &AppState, conn_id: u64, cmd: HostCommand) -> Result<Outcome, ShowError> {
    let epoch = {
        let mut l = state.lobby.state.lock().await;
        let Some(conn) = l.conns.get(&conn_id) else { return Err(ShowError::WrongStep) };
        if conn.channel != Channel::Host {
            l.send(conn_id, RoomServerMessage::error("invalid_message", "Host commands are only accepted on /ws/host"));
            return Err(ShowError::WrongStep);
        }
        match conn.host_epoch.filter(|e| state.host.is_current(*e)) {
            Some(e) => e,
            None => {
                l.kick_conn(conn_id, KICK_REASON_HOST_REVOKED);
                return Err(ShowError::WrongStep);
            }
        }
    };
    let pinned_version = cmd.pinned_version();
    let cmd = match ShowGmCommand::try_from(cmd) {
        Ok(cmd) => cmd,
        Err(why) => {
            invalid(state, conn_id, why).await;
            return Err(ShowError::WrongStep);
        }
    };
    run_show_command(state, conn_id, cmd, Some(HostAdmit { epoch, pinned_version })).await
}

/// A `/ws/host` command's admission, re-checked under the lock that applies it.
#[derive(Debug, Clone, Copy)]
struct HostAdmit {
    /// The pairing the socket was admitted under.
    epoch: u64,
    /// DER-180: the show `version` a command whose GM form has no version
    /// (act jump, auto-advance) was tapped against.
    pinned_version: Option<u64>,
}

/// DER-108: one room command from the paired host phone. It is admitted
/// (a `/ws/host` socket whose pairing is still current) under the lobby lock
/// that then applies it, through the laptop's own code ([`apply_room`],
/// [`rotate_locked`]), so a frame in flight during Revoke never lands.
pub async fn host_room_message(state: &AppState, conn_id: u64, msg: HostRoomMessage) {
    let roster = roster(state).await;
    let mut l = state.lobby.state.lock().await;
    let Some(conn) = l.conns.get(&conn_id) else { return };
    if conn.channel != Channel::Host {
        l.send(conn_id, RoomServerMessage::error("invalid_message", "Host commands are only accepted on /ws/host"));
        return;
    }
    if !conn.host_epoch.is_some_and(|e| state.host.is_current(e)) {
        l.kick_conn(conn_id, KICK_REASON_HOST_REVOKED);
        return;
    }
    let msg = match msg {
        HostRoomMessage::RotateJoinCode { expect_version } => {
            if !l.room_stale(conn_id, expect_version) {
                rotate_locked(state, &mut l, &roster);
            }
            return;
        }
        HostRoomMessage::SetQrSnapped { snapped, expect_version } => GmClientMessage::SetQrSnapped { snapped, expect_version },
        HostRoomMessage::PlaySfx { clip } => GmClientMessage::PlaySfx { clip },
        HostRoomMessage::KickPlayer { member_id, occupant, expect_version } => GmClientMessage::KickPlayer { member_id, occupant, expect_version },
        HostRoomMessage::AddGuest { name, expect_version } => GmClientMessage::AddGuest { name, expect_version },
        HostRoomMessage::SetPaused { paused, expect_version } => {
            if l.pause_stale(conn_id, expect_version) {
                return;
            }
            GmClientMessage::SetPaused { paused }
        }
    };
    apply_room(state, &mut l, conn_id, msg, &roster);
}

/// DER-84: changes the pairing (Revoke on `/gm`, or another phone paired)
/// and, if `change` says so, closes every `/ws/host` socket. Both
/// happen under the lobby lock, the lock every host command is checked and
/// applied under, so no command can pass the epoch check and then land after
/// the pairing moved on. Lock order: lobby, then the pairing's own mutex
/// (taken and released inside `change`, with no await in between).
pub async fn change_host_pairing<T>(state: &AppState, change: impl FnOnce(&crate::host::HostPairing) -> (T, bool)) -> T {
    let mut l = state.lobby.state.lock().await;
    let (out, close) = change(&state.host);
    if !close {
        return out;
    }
    let mut hosts: Vec<u64> = l.conns.iter().filter(|(_, c)| c.channel == Channel::Host).map(|(id, _)| *id).collect();
    hosts.sort_unstable();
    for id in hosts {
        l.kick_conn(id, KICK_REASON_HOST_REVOKED);
    }
    out
}

/// DER-86: closes device `id`'s `/ws/gm` sockets (its pairing ended by
/// itself), under the lobby lock, so a frame it already sent finds no connection.
pub async fn close_gm_device_sockets(state: &AppState, id: u64) {
    kick_gm_device(&mut *state.lobby.state.lock().await, id);
}

/// DER-86 Revoke: ends device `id`'s pairing and closes its `/ws/gm` sockets
/// in ONE lobby critical section, the lock every GM command is admitted and
/// applied under ([`admit_gm`]). `true` if it was paired. Lock order: lobby,
/// then the device list's own mutex (no await in between).
pub async fn revoke_gm_device(state: &AppState, id: u64) -> bool {
    let mut l = state.lobby.state.lock().await;
    let gone = state.gm_devices.revoke(id);
    kick_gm_device(&mut l, id);
    gone
}

fn kick_gm_device(l: &mut LobbyState, id: u64) {
    let mut gone: Vec<u64> = l.conns.iter().filter(|(_, c)| c.gm_device == Some(id)).map(|(cid, _)| *cid).collect();
    gone.sort_unstable();
    for cid in gone {
        l.kick_conn(cid, KICK_REASON_GM_DEVICE_REVOKED);
    }
}

/// DER-86: open `/ws/gm` sockets per paired GM device (the `/gm` device list).
pub async fn gm_device_socket_counts(state: &AppState) -> HashMap<u64, usize> {
    let l = state.lobby.state.lock().await;
    let mut out = HashMap::new();
    for d in l.conns.values().filter_map(|c| c.gm_device) {
        *out.entry(d).or_insert(0) += 1;
    }
    out
}

/// DER-86: one frame from a paired GM device's socket runs only while its
/// pairing is live, holding off a revoke until it is done (a revoke that
/// won the race leaves the frame unapplied; the socket closes next).
async fn handle_device_frame(state: &AppState, conn_id: u64, channel: Channel, device: u64, text: &str) {
    match state.gm_devices.hold(device).await {
        Some(_held) => handle_text(state, conn_id, channel, text).await,
        None => {
            let mut l = state.lobby.state.lock().await;
            l.kick_conn(conn_id, KICK_REASON_GM_DEVICE_REVOKED);
        }
    }
}

/// DER-84: `/ws/host` sockets open now (the `/gm` "Paired" line).
pub async fn host_socket_count(state: &AppState) -> usize {
    state.lobby.state.lock().await.conns.values().filter(|c| c.channel == Channel::Host).count()
}

/// Applies a GM show command. `host`: it came from the paired phone's
/// `/ws/host` under that pairing (DER-84), re-checked here under the lock that
/// applies it, so a frame in flight while the laptop revokes or re-pairs
/// never lands; the phone's Start only ever leaves the lobby; and (DER-180) a
/// pinned version the show has moved past refuses the command unapplied.
async fn run_show_command(state: &AppState, conn_id: u64, cmd: ShowGmCommand, host: Option<HostAdmit>) -> Result<Outcome, ShowError> {
    let deck = if cmd.needs_deck() { Some(deck_source(state).await) } else { None };
    let roster = roster(state).await;
    let mut l = state.lobby.state.lock().await;
    // A `/ws/gm` command is admitted here, under the lock that applies it.
    if host.is_none() && !admit_gm(state, &mut l, conn_id) {
        return Err(ShowError::WrongStep);
    }
    if let Some(HostAdmit { epoch, pinned_version }) = host {
        let live = l.conns.get(&conn_id).is_some_and(|c| c.channel == Channel::Host && c.host_epoch == Some(epoch)) && state.host.is_current(epoch);
        if !live {
            l.kick_conn(conn_id, KICK_REASON_HOST_REVOKED);
            return Err(ShowError::WrongStep);
        }
        if matches!(cmd, ShowGmCommand::ShowStart { .. }) && l.show.room_phase() != RoomPhase::Lobby {
            l.send(conn_id, RoomServerMessage::error("wrong_step", "The show has already started"));
            return Err(ShowError::WrongStep);
        }
        if pinned_version.is_some_and(|v| v != l.show.version()) {
            l.send(conn_id, show_error(&ShowError::StaleVersion, None));
            return Err(ShowError::StaleVersion);
        }
    }
    let before = l.show.room_phase();
    let seats = l.seat_refs();
    let now = l.now();
    let result = l.show.gm(&cmd, deck.as_ref(), &ShowCtx { seats: &seats, now_ms: now, timers: state.config.timers });
    match &result {
        Ok(Outcome::Changed) => {
            broadcast_show(state, &l);
            if matches!(cmd, ShowGmCommand::ShowStart { .. }) || (before == RoomPhase::Lobby && deck.is_some()) {
                warm_photos(state, l.show.active_deck_media_ids(), &state.photo_cache.deck);
            }
            if l.show.room_phase() != before {
                broadcast_snapshot(state, &l, &roster);
            }
        }
        Ok(Outcome::HostCuesOnly) => l.send_host_cues(),
        Ok(Outcome::Unchanged) => {}
        Err(e) => l.send(conn_id, show_error(e, None)),
    }
    result
}

///
pub async fn disconnect(state: &AppState, conn_id: u64) {
    let needs_snapshot = {
        let mut l = state.lobby.state.lock().await;
        let Some(conn) = l.conns.remove(&conn_id) else { return };
        match conn.seat {
            Some(member_id) if l.seats.get(&member_id).is_some_and(|s| s.active_conn_id == Some(conn_id)) => {
                l.drop_conn(&member_id);
                if l.manual_clock.is_none() && l.seats.get(&member_id).is_some_and(|s| s.dropped_at.is_some()) {
                    let state = state.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(u64::try_from(show::SEAT_GRACE_MS).unwrap_or(0))).await;
                        expire_guests(&state).await;
                    });
                }
                settle_seats(state, &mut l);
                true
            }
            _ => false,
        }
    };
    if needs_snapshot {
        let roster = roster(state).await;
        let l = state.lobby.state.lock().await;
        broadcast_snapshot(state, &l, &roster);
    }
}

/// Drops guest seats whose grace ran out, and tells the room.
async fn expire_guests(state: &AppState) {
    {
        let mut l = state.lobby.state.lock().await;
        if !l.expire_guests() {
            return;
        }
        settle_seats(state, &mut l);
    }
    let roster = roster(state).await;
    let l = state.lobby.state.lock().await;
    broadcast_snapshot(state, &l, &roster);
}

/// The seat `conn_id` currently owns (verified against the seat's owner).
fn owned_seat(l: &LobbyState, conn_id: u64) -> Option<String> {
    let id = l.conns.get(&conn_id)?.seat.clone()?;
    l.seats.get(&id).filter(|s| s.active_conn_id == Some(conn_id))?;
    Some(id)
}

/// A `deviceKey` worth remembering: 16–64 URL-safe characters.
fn valid_device_key(key: &str) -> bool {
    (16..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// #131 seat takeover rule for guest-listener sockets: a seat nobody holds
/// (or this socket already holds) is free; a held seat only goes to the same
/// phone, proven by the device key it was claimed with (constant time).
fn may_take_seat(l: &LobbyState, conn_id: u64, member_id: &str, device_key: Option<&str>) -> bool {
    let Some(seat) = l.seats.get(member_id) else { return true };
    match seat.active_conn_id {
        None => true,
        Some(owner) if owner == conn_id => true,
        Some(_) => match (seat.device_key.as_deref(), device_key) {
            (Some(held), Some(offered)) => bool::from(subtle::ConstantTimeEq::ct_eq(held.as_bytes(), offered.as_bytes())),
            _ => false,
        },
    }
}

fn valid_guest_name(name: &str) -> Option<String> {
    let n = name.trim();
    let count = n.chars().count();
    ((1..=MAX_GUEST_NAME_CHARS).contains(&count) && !n.chars().any(char::is_control)).then(|| n.to_string())
}

pub async fn room_message(state: &AppState, conn_id: u64, msg: RoomClientMessage) {
    match msg {
        RoomClientMessage::Hello { .. } => {
            let roster = roster(state).await;
            let l = state.lobby.state.lock().await;
            let room = Box::new(l.snapshot(&roster, &join_url(state)));
            l.send(conn_id, RoomServerMessage::Snapshot { room, rev: l.bump_rev() });
        }
        RoomClientMessage::Ping { ts } => {
            state.lobby.state.lock().await.send(conn_id, RoomServerMessage::Pong { ts });
        }
        RoomClientMessage::JoinSeat { member_id, device_key } => {
            let Some(name) = roster_member(state, &member_id).await else {
                let l = state.lobby.state.lock().await;
                l.send(conn_id, RoomServerMessage::error("unknown_member", "That family member is not on the roster"));
                return;
            };
            let device_key = device_key.filter(|k| valid_device_key(k));
            let roster = roster(state).await;
            let mut l = state.lobby.state.lock().await;
            let Some(listener) = l.conns.get(&conn_id).map(|c| c.listener) else {
                return; // socket already gone
            };
            if listener == Listener::Guest && !may_take_seat(&l, conn_id, &member_id, device_key.as_deref()) {
                l.send(
                    conn_id,
                    RoomServerMessage::error(ERROR_SEAT_TAKEN, "That seat is in use on another phone. Ask the Game Master to free it, or join as a guest."),
                );
                return;
            }
            if !l.seats.contains_key(&member_id) {
                let seat = l.new_seat(name.clone(), false, None);
                l.seats.insert(member_id.clone(), seat);
            }
            // Claim first: it vacates this phone's previous seat (recording its ballot).
            l.claim(conn_id, &member_id);
            l.show.seat_joined(&member_id, device_key.as_deref());
            if let Some(seat) = l.seats.get_mut(&member_id) {
                seat.device_key = device_key;
            }
            l.send(conn_id, RoomServerMessage::SeatAssigned { member_id, name, is_guest: false });
            l.send_jeopardy_subject();
            broadcast_snapshot(state, &l, &roster);
            settle_seats(state, &mut l);
        }
        RoomClientMessage::JoinGuest { name, body_color, hat, member_id, device_key } => {
            let Some(name) = valid_guest_name(&name) else {
                let l = state.lobby.state.lock().await;
                l.send(conn_id, RoomServerMessage::error("invalid_name", format!("Guest names must be 1–{MAX_GUEST_NAME_CHARS} characters")));
                return;
            };
            let device_key = device_key.filter(|k| valid_device_key(k));
            let roster = roster(state).await;
            let mut l = state.lobby.state.lock().await;
            let Some(listener) = l.conns.get(&conn_id).map(|c| c.listener) else {
                return;
            };
            // The same guest seat back, while the seat grace still holds it.
            let back = member_id.filter(|id| {
                l.seats.get(id).is_some_and(|s| s.is_guest) && (listener == Listener::Gm || may_take_seat(&l, conn_id, id, device_key.as_deref()))
            });
            let seat = match back {
                Some(id) => Ok(id),
                None => l.add_guest(name.clone(), body_color, hat),
            };
            match seat {
                Ok(member_id) => {
                    l.claim(conn_id, &member_id);
                    // A phone that left a seat holding this round's ballot answers from the next one.
                    l.show.seat_joined(&member_id, device_key.as_deref());
                    let name = match l.seats.get_mut(&member_id) {
                        Some(s) => {
                            s.device_key = device_key;
                            s.name.clone()
                        }
                        None => name,
                    };
                    l.send(conn_id, RoomServerMessage::SeatAssigned { member_id, name, is_guest: true });
                    l.send_jeopardy_subject();
                    broadcast_snapshot(state, &l, &roster);
                    settle_seats(state, &mut l);
                }
                Err(e) => l.send(conn_id, e),
            }
        }
        RoomClientMessage::LeaveSeat => {
            let roster = roster(state).await;
            let mut l = state.lobby.state.lock().await;
            if let Some(id) = owned_seat(&l, conn_id) {
                l.vacate(&id);
                broadcast_snapshot(state, &l, &roster);
                settle_seats(state, &mut l);
            }
        }
        RoomClientMessage::Move { x, y } => {
            if !x.is_finite() || !y.is_finite() {
                return;
            }
            let l = state.lobby.state.lock().await;
            if let Some(member_id) = owned_seat(&l, conn_id) {
                broadcast(
                    state,
                    RoomServerMessage::PlayerMove {
                        member_id,
                        x: x.clamp(-1.0, 1.0),
                        y: y.clamp(-1.0, 1.0),
                    },
                );
            }
        }
        RoomClientMessage::Jump => {
            let l = state.lobby.state.lock().await;
            if let Some(member_id) = owned_seat(&l, conn_id) {
                broadcast(state, RoomServerMessage::PlayerJump { member_id });
            }
        }
        RoomClientMessage::Emote { kind } => {
            let mut l = state.lobby.state.lock().await;
            let Some(member_id) = owned_seat(&l, conn_id) else {
                l.send(conn_id, RoomServerMessage::error("not_seated", "Join a seat first"));
                return;
            };
            let now = Instant::now();
            let cd = kind.cooldown();
            let outcome = {
                let Some(seat) = l.seats.get_mut(&member_id) else { return };
                match seat.cooldowns.get(&kind).copied().filter(|u| *u > now) {
                    Some(until) => Err((until - now).as_millis().max(1) as u64),
                    None => {
                        seat.cooldowns.insert(kind, now + cd);
                        if kind == LobbyEmoteKind::Toot {
                            seat.toot_until_ms = chrono::Utc::now().timestamp_millis() + cd.as_millis() as i64;
                        }
                        Ok(seat.name.clone())
                    }
                }
            };
            match outcome {
                Err(remaining_ms) => l.send(conn_id, RoomServerMessage::CooldownRejected { kind, remaining_ms }),
                Ok(name) => {
                    l.show.record_emote(&SeatRef { id: member_id.clone(), name: name.clone() }, kind);
                    broadcast(
                        state,
                        RoomServerMessage::PlayerEmote {
                            member_id,
                            name,
                            kind,
                            cooldown_ms: cd.as_millis() as u64,
                        },
                    )
                }
            }
        }
        RoomClientMessage::SwapHat { hat } => {
            let mut l = state.lobby.state.lock().await;
            let Some(member_id) = owned_seat(&l, conn_id) else {
                l.send(conn_id, RoomServerMessage::error("not_seated", "Join a seat first"));
                return;
            };
            if let Some(seat) = l.seats.get_mut(&member_id) {
                match &mut seat.guest_avatar {
                    Some(a) => a.hat = hat,
                    None => seat.hat_override = Some(hat),
                }
            }
            let me = l.seat_ref(&member_id);
            l.show.record_hat(&me, hat, now_ms());
            broadcast(state, RoomServerMessage::PlayerHat { member_id, hat });
        }
    }
}

pub async fn gm_message(state: &AppState, conn_id: u64, msg: GmClientMessage) {
    if let GmClientMessage::SetPhase { phase } = msg {
        // Legacy coarse phase switch: it drives the show (one source of truth).
        let cmd = ShowGmCommand::ShowJumpAct { phase: ShowPhase::from_room_phase(phase) };
        if show_gm_message(state, conn_id, cmd).await.is_ok() {
            let roster = roster(state).await;
            let l = state.lobby.state.lock().await;
            broadcast_snapshot(state, &l, &roster);
        }
        return;
    }
    let roster = roster(state).await;
    // Admitted (registered `/ws/gm` socket, live pairing) under the
    // lock hold that applies the command.
    let Some(mut l) = lock_gm(state, conn_id).await else { return };
    apply_room(state, &mut l, conn_id, msg, &roster);
}

/// Applies one admitted room command (from `/ws/gm`, or the host phone's
/// subset) under the lobby lock its caller admitted it under.
fn apply_room(state: &AppState, l: &mut LobbyState, conn_id: u64, msg: GmClientMessage, roster: &Roster) {
    match msg {
        GmClientMessage::Ping { ts } => l.send(conn_id, RoomServerMessage::Pong { ts }),
        GmClientMessage::UnstickAll => broadcast(state, RoomServerMessage::UnstickAll),
        GmClientMessage::PlaySfx { clip } => broadcast(state, RoomServerMessage::Sfx { clip }),
        GmClientMessage::SetQrSnapped { snapped, expect_version } => {
            if l.room_stale(conn_id, expect_version) {
                return;
            }
            let yeet = snapped && !l.qr_snapped;
            l.qr_snapped = snapped;
            l.room_version += 1;
            broadcast(state, RoomServerMessage::QrSnapped { snapped, yeet });
            broadcast_snapshot(state, l, roster);
        }
        GmClientMessage::SetPhase { .. } => {} // handled above (the show path)
        GmClientMessage::SetPaused { paused } => {
            // DER-180: a change moves the pause version, so the host phone's
            // tap against the pause state before it (a double tap) is refused.
            if l.paused != paused {
                l.pause_version += 1;
            }
            l.paused = paused;
            broadcast_snapshot(state, l, roster);
            // D-29: the room-wide pause also holds a reveal's auto-advance.
            let now = l.now();
            if l.show.set_room_paused(paused, now) == Outcome::Changed {
                broadcast_show(state, l);
            }
        }
        GmClientMessage::SetTvMuted { muted } => {
            l.tv_muted = muted;
            broadcast_snapshot(state, l, roster);
        }
        GmClientMessage::KickPlayer { member_id, occupant, expect_version } => {
            if l.room_stale(conn_id, expect_version) {
                return;
            }
            let Some((owner, holder)) = l.seats.get(&member_id).map(|s| (s.active_conn_id, s.occupant)) else {
                l.send(conn_id, RoomServerMessage::error("not_found", "No such player in the room"));
                return;
            };
            if holder != occupant {
                l.send(conn_id, RoomServerMessage::error(ERROR_STALE_ROOM, "Someone else has that seat now. Check the roster again"));
                return;
            }
            if let Some(owner) = owner {
                l.kick_conn(owner, KICK_REASON_GM);
            }
            l.room_version += 1;
            l.show.seat_removed(&member_id);
            l.vacate(&member_id);
            broadcast_snapshot(state, l, roster);
            settle_seats(state, l);
        }
        GmClientMessage::AddGuest { name, expect_version } => {
            if l.room_stale(conn_id, expect_version) {
                return;
            }
            let Some(name) = valid_guest_name(&name) else {
                l.send(conn_id, RoomServerMessage::error("invalid_name", format!("Guest names must be 1–{MAX_GUEST_NAME_CHARS} characters")));
                return;
            };
            match l.add_guest(name, None, None) {
                Ok(_) => {
                    l.room_version += 1;
                    broadcast_snapshot(state, l, roster);
                }
                Err(e) => l.send(conn_id, e),
            }
        }
    }
}

/// The ONE admission check for every `/ws/gm` command (room
/// commands in [`gm_message`], `show-*` commands in [`run_show_command`]),
/// run on the lobby guard that then applies the command. Revoke ends a
/// pairing and closes its sockets under this same lock
/// ([`revoke_gm_device`]), so a command lands wholly before a revoke or not
/// at all. Refused: a connection that is no longer registered (a socket
/// Revoke already closed), one on another channel, and a GM device whose
/// pairing ended (revoked or expired; its socket is closed).
fn admit_gm(state: &AppState, l: &mut LobbyState, conn_id: u64) -> bool {
    let Some((channel, device)) = l.conns.get(&conn_id).map(|c| (c.channel, c.gm_device)) else { return false };
    if channel != Channel::Gm {
        l.send(conn_id, RoomServerMessage::error("invalid_message", "GM commands are only accepted on /ws/gm"));
        return false;
    }
    if device.is_some_and(|d| !state.gm_devices.is_paired(d)) {
        l.kick_conn(conn_id, KICK_REASON_GM_DEVICE_REVOKED);
        return false;
    }
    true
}

/// The lobby lock for one `/ws/gm` command, if [`admit_gm`] admits it.
async fn lock_gm(state: &AppState, conn_id: u64) -> Option<tokio::sync::MutexGuard<'_, LobbyState>> {
    let mut l = state.lobby.state.lock().await;
    admit_gm(state, &mut l, conn_id).then_some(l)
}

/// Parses one text frame for `channel` and applies it. Anything that is not a
/// valid message for THIS channel is answered with `invalid_message` and does
/// not touch room state.
pub async fn handle_text(state: &AppState, conn_id: u64, channel: Channel, text: &str) {
    match (channel, is_show_frame(text)) {
        (Channel::Room, false) => match serde_json::from_str::<RoomClientMessage>(text) {
            Ok(m) => room_message(state, conn_id, m).await,
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
        // Player show commands only: host `show-*` commands do not parse here.
        (Channel::Room, true) => match serde_json::from_str::<ShowRoomCommand>(text) {
            Ok(m) => show_room_message(state, conn_id, m).await,
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
        (Channel::Gm, false) => match serde_json::from_str::<GmClientMessage>(text) {
            Ok(m) => gm_message(state, conn_id, m).await,
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
        (Channel::Gm, true) => match serde_json::from_str::<ShowGmCommand>(text) {
            Ok(m) => {
                let _ = show_gm_message(state, conn_id, m).await;
            }
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
        // DER-84: the host bar's whitelist only; other GM frames do not parse.
        (Channel::Host, true) => match serde_json::from_str::<HostCommand>(text) {
            Ok(m) => {
                let _ = host_message(state, conn_id, m).await;
            }
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
        // DER-108: the host phone's room subset (QR, sound, roster, join code).
        (Channel::Host, false) => match serde_json::from_str::<HostRoomMessage>(text) {
            Ok(m) => host_room_message(state, conn_id, m).await,
            Err(e) => invalid(state, conn_id, &e.to_string()).await,
        },
    }
}

/// Whether a frame's `type` is a `show-*` command (picks the parser).
fn is_show_frame(text: &str) -> bool {
    #[derive(Deserialize)]
    struct Type<'a> {
        #[serde(rename = "type", borrow)]
        ty: std::borrow::Cow<'a, str>,
    }
    serde_json::from_str::<Type>(text).is_ok_and(|t| t.ty.starts_with("show-"))
}

async fn invalid(state: &AppState, conn_id: u64, detail: &str) {
    let detail: String = detail.chars().take(160).collect();
    let l = state.lobby.state.lock().await;
    l.send(conn_id, RoomServerMessage::error("invalid_message", format!("Unsupported message: {detail}")));
}

// ---------------------------------------------------------------------------
// HTTP + WebSocket endpoints
// ---------------------------------------------------------------------------

/// Routes to mount on the GM listener, wrapped in `gm_guard` by the caller.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/room/info", get(room_info))
        .route("/api/room/selfie/{member_id}", get(room_selfie))
        .route("/api/room/media/{item_id}/file", get(room_media))
        .route("/api/room/scrapbook", get(scrapbook))
        .route("/api/room/lore", get(lore))
        .route("/ws/room", get(ws_room))
        .route("/ws/gm", get(ws_gm))
}

/// DER-86: a roster member's selfie for the room (`/tv`, `/play`) on the GM
/// listener. Every room frame lists the roster, selfies included, so any
/// member with one may be shown. Looked up by id only; the stored file and
/// type, served like GM Studio's own copy.
async fn room_selfie(State(state): State<AppState>, Path(member_id): Path<String>, req: Request) -> Response {
    let found = {
        let store = state.store.lock().await;
        store.member(&member_id).and_then(|m| m.selfie.as_ref().map(|s| (store.member_dir(&m.id).join(&s.file_name), s.mime_type.clone())))
    };
    match found {
        Some((path, mime)) => crate::files::serve_upload(path, &mime, req).await,
        None => ApiError::not_found().into_response(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScrapbookPhoto {
    id: String,
    url: String,
    caption: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    happened_at: Option<String>,
}

fn scrapbook_items(store: &crate::store::Store) -> Vec<ScrapbookPhoto> {
    let media: Vec<_> = store.media.iter().map(|m| m.to_api(UrlScope::Room)).collect();
    show::scrapbook_photos(&media, &store.prompts).into_iter().map(|m| ScrapbookPhoto {
        id: m.id.clone(), url: m.media_url.clone(), caption: m.caption.clone(), happened_at: m.happened_at.clone(),
    }).collect()
}

/// One worker per source, sharing the cache's single warm-up slot. While busy,
/// keep only the latest list. Dropping the app closes both channels.
fn warm_photos(state: &AppState, ids: HashSet<String>, batch: &crate::files::WarmList) {
    if ids.is_empty() {
        return;
    }
    let sender = batch.get_or_init(|| {
        let (sender, mut lists) = tokio::sync::watch::channel(HashSet::<String>::new());
        let weak = std::sync::Arc::downgrade(&state.0);
        tokio::spawn(async move {
            while lists.changed().await.is_ok() {
                let photos = {
                    let Some(state) = weak.upgrade() else { return };
                    let store = state.store.lock().await;
                    let ids = lists.borrow_and_update();
                    store.media.iter()
                        .filter(|m| ids.contains(&m.id) && m.kind == crate::model::MediaKind::Photo)
                        .map(|m| (store.member_dir(&m.member_id).join(&m.file_name), m.mime_type.clone()))
                        .collect::<Vec<_>>()
                };
                for (path, mime) in photos {
                    let Some(state) = weak.upgrade() else { return };
                    crate::files::warm_display_photo(&state.photo_cache, &path, &mime, 1600).await;
                }
            }
        });
        sender
    });
    sender.send_replace(ids);
}

async fn lore(State(state): State<AppState>) -> Json<Vec<String>> {
    Json(show::lore(&state.store.lock().await.prompts))
}

async fn scrapbook(State(state): State<AppState>) -> Json<serde_json::Value> {
    // Read the live candidates first, then exclude the current run's
    // frozen media. Never hold the store and lobby locks together.
    let mut photos = {
        let store = state.store.lock().await;
        scrapbook_items(&store)
    };
    let active = state.lobby.state.lock().await.show.active_deck_media_ids();
    photos.retain(|m| !active.contains(&m.id));
    warm_photos(&state, photos.iter().map(|m| m.id.clone()).collect(), &state.photo_cache.scrapbook);
    Json(serde_json::json!({ "photos": photos }))
}

/// Room peers can load photos in the lobby reel and media already shown.
/// The laptop and paired GM devices may preview any submission.
async fn room_media(State(state): State<AppState>, Path(item_id): Path<String>, req: Request) -> Response {
    let gm = crate::gm_device::has_gm_access(&state, crate::pairing::peer_of(req.extensions()), req.headers());
    let (found, candidate) = {
        let store = state.store.lock().await;
        let found = store.media.iter()
            .find(|m| m.id == item_id && (gm || m.status != crate::model::SubmissionStatus::Rejected))
            .map(|m| (store.member_dir(&m.member_id).join(&m.file_name), m.mime_type.clone()));
        let candidate = !gm && found.is_some() && scrapbook_items(&store).iter().any(|m| m.id == item_id);
        (found, candidate)
    };
    if !gm {
        let l = state.lobby.state.lock().await;
        let _ = l.public_show();
        let shown = l.shown_media.lock().unwrap_or_else(|e| e.into_inner()).contains(&item_id);
        if !shown && (!candidate || l.show.active_deck_media_ids().contains(&item_id)) {
            return ApiError::not_found().into_response();
        }
    }
    match found {
        Some((path, mime)) => {
            let width = crate::files::parse_display_width(req.uri().query());
            crate::files::serve_upload_resized(path, &mime, width, &state.photo_cache, req).await
        }
        None => ApiError::not_found().into_response(),
    }
}

/// The phone-only room surface for the guest listener, wrapped in the
/// join-code guard by the caller. No `/ws/gm`: GM commands have no route here.
pub fn guest_router() -> Router<AppState> {
    Router::new().route("/api/room/info", get(room_info_guest)).route("/ws/room", get(ws_room_guest))
}

async fn room_info(State(state): State<AppState>) -> Json<LobbySnapshot> {
    Json(snapshot(&state).await)
}

/// What a guest-listener phone may see of a room frame. Phones
/// never show the TV QR, so `joinUrl` (the current join code, or the LAN
/// address when no public base is set) is blanked on every frame written to a
/// guest socket and on the guest `/api/room/info`; only `/tv` and `/gm` on the
/// GM listener get it. A socket the GM's rotation just revoked can therefore
/// never read the replacement code, whatever frame races its kick.
pub fn for_guest(mut msg: RoomServerMessage) -> RoomServerMessage {
    if let RoomServerMessage::Snapshot { room, .. } = &mut msg {
        room.join_url.clear();
    }
    msg
}

async fn room_info_guest(State(state): State<AppState>) -> Json<LobbySnapshot> {
    let mut snap = snapshot(&state).await;
    snap.join_url.clear();
    Json(snap)
}

/// Browsers always send `Origin` on WebSocket handshakes and never preflight
/// them, so refuse pages served from anywhere but this machine / the LAN
/// (cross-site WebSocket hijacking). Non-browser clients may omit it.
fn origin_allowed(headers: &HeaderMap) -> bool {
    match headers.get(header::ORIGIN) {
        None => true,
        Some(v) => v.to_str().ok().is_some_and(|o| {
            let rest = o.strip_prefix("http://").or_else(|| o.strip_prefix("https://"));
            rest.is_some_and(|r| !r.contains('/') && is_local_host(r))
        }),
    }
}

/// On the guest listener any tunnel hostname is legitimate, so a
/// browser page may connect only from the SAME origin it was served from
/// (`Origin` host == `Host`). Non-browser clients may omit `Origin`.
pub(crate) fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return true };
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).map(str::to_ascii_lowercase);
    origin.to_str().ok().is_some_and(|o| {
        let rest = o.strip_prefix("http://").or_else(|| o.strip_prefix("https://"));
        rest.is_some_and(|r| !r.contains('/') && Some(r.to_ascii_lowercase()) == host)
    })
}

fn upgrade(state: AppState, ws: WebSocketUpgrade, channel: Channel, guest_epoch: Option<u64>) -> Response {
    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| run_socket(state, socket, channel, guest_epoch, None, None))
}

/// DER-84: `/ws/host` for the phone paired under `host_epoch` (checked by the caller and again at connect).
pub(crate) fn upgrade_host(state: AppState, ws: WebSocketUpgrade, host_epoch: u64) -> Response {
    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| run_socket(state, socket, Channel::Host, None, Some(host_epoch), None))
}

fn refuse_origin() -> Response {
    tracing::warn!("blocked room WebSocket from a foreign Origin");
    ApiError::forbidden("The live room only accepts pages served from this computer or your home network").into_response()
}

async fn ws_room(State(state): State<AppState>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if !origin_allowed(&headers) {
        return refuse_origin();
    }
    upgrade(state, ws, Channel::Room, None)
}

async fn ws_gm(
    State(state): State<AppState>,
    device: Option<axum::Extension<crate::gm_device::GmDeviceAdmission>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !origin_allowed(&headers) {
        return refuse_origin();
    }
    // DER-86: a paired GM device's socket stays tied to its pairing.
    let device = device.map(|axum::Extension(d)| d.0);
    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| run_socket(state, socket, Channel::Gm, None, None, device))
}

/// `/ws/room` on the guest listener: admitted by the join-code guard, which
/// records the code generation the socket must still match when it connects.
async fn ws_room_guest(
    State(state): State<AppState>,
    admission: Option<axum::Extension<crate::GuestAdmission>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(axum::Extension(admission)) = admission else {
        return ApiError::forbidden("A room join code is required").into_response();
    };
    if !same_origin(&headers) {
        return refuse_origin();
    }
    upgrade(state, ws, Channel::Room, Some(admission.epoch))
}

async fn send_json(socket: &mut WebSocket, msg: &RoomServerMessage) -> bool {
    match serde_json::to_string(msg) {
        Ok(text) => socket.send(Message::Text(text.into())).await.is_ok(),
        Err(_) => true,
    }
}

/// What the writer did with one direct-queue item.
enum Direct {
    Sent,
    Closed,
}

/// DER-123 review: the host phone's answer key is checked against the live
/// pairing when it is written, not when it was queued. A key queued before
/// the laptop revoked or re-paired, or one for a socket whose pairing ran out
/// its session while idle, is never written: the socket is told why and closed.
fn key_no_longer_ours(state: &AppState, host_epoch: Option<u64>, m: &RoomServerMessage) -> bool {
    matches!(m, RoomServerMessage::ShowHostKey { .. }) && !host_epoch.is_some_and(|e| state.host.is_current(e))
}

/// Writes the revoked-host kick and closes (instead of a key the pairing no longer covers).
async fn close_stale_host(socket: &mut WebSocket) -> Direct {
    let _ = send_json(socket, &RoomServerMessage::Kicked { reason: KICK_REASON_HOST_REVOKED.into() }).await;
    let _ = socket.send(Message::Close(None)).await;
    Direct::Closed
}

async fn write_direct(state: &AppState, socket: &mut WebSocket, gate: &mut FrameGate, guest: bool, host_epoch: Option<u64>, out: Option<Outbound>) -> Direct {
    match out {
        Some(Outbound::Msg(m)) => {
            if key_no_longer_ours(state, host_epoch, &m) {
                return close_stale_host(socket).await;
            }
            let m = if guest { for_guest(m) } else { m };
            if gate.admit(&m, false) && !send_json(socket, &m).await {
                return Direct::Closed;
            }
            Direct::Sent
        }
        Some(Outbound::Close) | None => {
            let _ = socket.send(Message::Close(None)).await;
            Direct::Closed
        }
    }
}

/// Pings one socket may have answered back to back. A phone pings every
/// 5 s; anything past this burst refills at [`PING_REFILL`] per ping.
pub const PING_BURST: u32 = 3;
pub const PING_REFILL: std::time::Duration = std::time::Duration::from_secs(1);

/// A per-connection token bucket for heartbeat pings, so a flood on one
/// socket costs only a JSON parse per frame and never reaches the room lock.
#[derive(Debug, Clone)]
pub struct PingBudget {
    tokens: u32,
    last: std::time::Instant,
}

impl PingBudget {
    pub fn new(now: std::time::Instant) -> Self {
        Self { tokens: PING_BURST, last: now }
    }

    /// Whether a ping arriving at `now` gets a pong.
    pub fn allow(&mut self, now: std::time::Instant) -> bool {
        let earned = now.saturating_duration_since(self.last).as_millis() / PING_REFILL.as_millis();
        if u128::from(self.tokens) + earned >= u128::from(PING_BURST) {
            self.tokens = PING_BURST;
        } else if earned > 0 {
            // `earned < PING_BURST` here.
            self.tokens += earned as u32;
            self.last += PING_REFILL * earned as u32;
        }
        if self.tokens == 0 {
            return false;
        }
        if self.tokens == PING_BURST {
            // A full bucket starts refilling from this ping, not from long ago.
            self.last = now;
        }
        self.tokens -= 1;
        true
    }
}

/// The `ts` of a heartbeat `{"type":"ping","ts":…}` frame (either
/// channel), or `None` for any other frame.
pub fn ping_ts(text: &str) -> Option<serde_json::Number> {
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "kebab-case")]
    enum Frame {
        Ping { ts: serde_json::Number },
    }
    match serde_json::from_str::<Frame>(text) {
        Ok(Frame::Ping { ts }) => Some(ts),
        _ => None,
    }
}

async fn run_socket(state: AppState, mut socket: WebSocket, channel: Channel, guest_epoch: Option<u64>, host_epoch: Option<u64>, gm_device: Option<u64>) {
    // Subscribe before registering so nothing between snapshot and loop is
    // missed; the gate drops what the opening snapshot already covers.
    let mut events = state.lobby.tx.subscribe();
    let guest = guest_epoch.is_some();
    let Some((conn_id, mut direct, first)) = connect_as(&state, channel, guest_epoch, host_epoch, gm_device).await else {
        // Admitted with a join code the GM has since rotated (or, DER-84, a host pairing that ended; DER-86, a GM device's).
        let reason = if channel == Channel::Host {
            KICK_REASON_HOST_REVOKED
        } else if gm_device.is_some() {
            KICK_REASON_GM_DEVICE_REVOKED
        } else {
            KICK_REASON_CODE_ROTATED
        };
        let kicked = RoomServerMessage::Kicked { reason: reason.into() };
        let _ = send_json(&mut socket, &kicked).await;
        let _ = socket.send(Message::Close(None)).await;
        return;
    };
    let mut gate = FrameGate::default();
    let mut pings = PingBudget::new(std::time::Instant::now());
    let mut ok = true;
    for m in first {
        if ok && key_no_longer_ours(&state, host_epoch, &m) {
            close_stale_host(&mut socket).await;
            ok = false;
        }
        let m = if guest { for_guest(m) } else { m };
        gate.admit(&m, true);
        ok = ok && send_json(&mut socket, &m).await;
    }
    if ok {
        'run: loop {
            tokio::select! {
                incoming = socket.recv() => match incoming {
                    // The heartbeat is answered right here, without the room lock; over budget it is dropped.
                    Some(Ok(Message::Text(text))) => match ping_ts(text.as_str()) {
                        Some(ts) => {
                            if pings.allow(std::time::Instant::now()) && !send_json(&mut socket, &RoomServerMessage::Pong { ts }).await {
                                break;
                            }
                        }
                        None => match gm_device {
                            Some(d) => handle_device_frame(&state, conn_id, channel, d, text.as_str()).await,
                            None => handle_text(&state, conn_id, channel, text.as_str()).await,
                        },
                    },
                    Some(Ok(Message::Binary(_))) => invalid(&state, conn_id, "binary frames are not supported").await,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                },
                out = direct.recv() => {
                    if let Direct::Closed = write_direct(&state, &mut socket, &mut gate, guest, host_epoch, out).await {
                        break;
                    }
                }
                event = events.recv() => {
                    // Anything queued for this socket before
                    // the broadcast was made goes first. A kick (rotation,
                    // GM, reclaim) is queued in the same critical section
                    // BEFORE the broadcast that follows it, so a revoked
                    // socket closes here and never writes that broadcast.
                    while let Ok(out) = direct.try_recv() {
                        if let Direct::Closed = write_direct(&state, &mut socket, &mut gate, guest, host_epoch, Some(out)).await {
                            break 'run;
                        }
                    }
                    match event {
                        Ok(m) => {
                            let m = if guest { for_guest(m) } else { m };
                            if gate.admit(&m, false) && !send_json(&mut socket, &m).await {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            // Too slow to keep up: resync with the authoritative
                            // state; the gate then skips the older backlog.
                            let Some(m) = lag_resync(&state, conn_id).await else {
                                // Revoked while resyncing: write its queued kick and close, nothing else.
                                while let Direct::Sent = write_direct(&state, &mut socket, &mut gate, guest, host_epoch, direct.recv().await).await {}
                                break;
                            };
                            let m = if guest { for_guest(m) } else { m };
                            gate.admit(&m, true);
                            if !send_json(&mut socket, &m).await {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    }
    disconnect(&state, conn_id).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn d40_deck_hashes_only_readable_non_rejected_photos() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let path = {
            let mut store = state.store.lock().await;
            for (id, kind, status) in [("a", "photo", "approved"), ("b", "photo", "pending"),
                ("c", "photo", "rejected"), ("d", "video", "approved"), ("missing", "photo", "approved")] {
                store.media.push(serde_json::from_value(json!({
                    "id": id, "memberId": "ann", "memberName": "Ann", "kind": kind, "mimeType": "image/jpeg",
                    "sizeBytes": 3, "fileName": format!("{id}.jpg"), "caption": "", "status": status,
                    "assignedAct": "receipts", "exifStripped": true, "createdAt": "x"
                })).unwrap());
            }
            store.member_dir("ann")
        };
        std::fs::create_dir_all(&path).unwrap();
        for id in ["a", "b", "c", "d"] { std::fs::write(path.join(format!("{id}.jpg")), b"abc").unwrap(); }
        let hashes = deck_source(&state).await.media_hashes;
        assert_eq!(hashes.len(), 2);
        assert_eq!(hashes["a"], "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(hashes["b"], hashes["a"]);
    }

    #[tokio::test]
    async fn nickname_in_room_and_deck_keeps_both_names_redacted() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let mut member: crate::model::MemberRecord = serde_json::from_value(json!({
            "id":"a", "name":"Ann", "nickname":"  ", "bodyColor":"lavender", "hat":"party", "createdAt":""
        })).unwrap();
        assert_eq!(display_name(&member), "Ann");
        member.nickname = Some(" Nanners ".into());
        state.store.lock().await.members.push(member);
        let name = roster_member(&state, "a").await.unwrap();
        assert_eq!(name, "Nanners");
        {
            let mut lobby = state.lobby.state.lock().await;
            let seat = lobby.new_seat(name, false, None);
            lobby.seats.insert("a".into(), seat);
        }
        let room = snapshot(&state).await;
        assert_eq!(room.players[0].name, "Nanners");
        assert_eq!(room.roster_choices[0].name, "Nanners");
        let mut src = deck_source(&state).await;
        assert_eq!(src.members[0].1, "Nanners");
        src.prompts.push(serde_json::from_value(json!({
            "id":"p", "memberId":"a", "memberName":"Ann", "category":"quote", "promptText":"",
            "answerText":"Ann goes by Nanners today", "status":"approved", "assignedAct":"unassigned", "createdAt":""
        })).unwrap());
        // The board is private to show. Inspect the generated clue, not just its source names.
        let deck = show::ShowDeck::build(&src, 1, 5);
        assert!(format!("{deck:?}").contains("___ goes by ___ today"));
    }

    /// A host frame that passed the pairing check, then waited while
    /// the laptop revoked (or re-paired), must not land; and the phone's Start
    /// only ever leaves the lobby.
    #[tokio::test]
    async fn pr164_host_commands_recheck_pairing_and_lobby_where_the_show_changes() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let now = std::time::Instant::now();
        let (_, epoch) = state.host.redeem("p", &state.host.start(now), "", "p", now).unwrap();
        let (id, _rx, _) = connect_host(&state, epoch).await.unwrap();
        // In flight: the per-frame check already passed, then the laptop revokes.
        assert!(state.host.revoke());
        let start = || ShowGmCommand::ShowStart { expect_version: None };
        assert_eq!(run_show_command(&state, id, start(), Some(HostAdmit { epoch, pinned_version: None })).await, Err(ShowError::WrongStep));
        assert_eq!(state.lobby.state.lock().await.show.phase(), ShowPhase::Lobby, "a revoked phone's frame never lands");
        assert!(!state.lobby.state.lock().await.conns.contains_key(&id), "and its socket is closed");
        // A live pairing: Start leaves the lobby once; a late second Start is refused.
        let (_, epoch) = state.host.redeem("p", &state.host.start(now), "", "p", now).unwrap();
        let (id, _rx, _) = connect_host(&state, epoch).await.unwrap();
        assert_eq!(run_show_command(&state, id, start(), Some(HostAdmit { epoch, pinned_version: None })).await, Ok(Outcome::Changed));
        let v = state.lobby.state.lock().await.show.version();
        assert_eq!(run_show_command(&state, id, start(), Some(HostAdmit { epoch, pinned_version: None })).await, Err(ShowError::WrongStep));
        assert_eq!(state.lobby.state.lock().await.show.version(), v, "the live run is untouched");
        // The laptop's own unversioned Start (on `/ws/gm`) still restarts on purpose.
        let (gm, _gm_rx, _) = connect_as(&state, Channel::Gm, None, None, None).await.unwrap();
        assert_eq!(run_show_command(&state, gm, start(), None).await, Ok(Outcome::Changed));
    }

    /// A paired GM device's frame that passed its admission (the
    /// pairing hold and the `/ws/gm` registration check), then waited while
    /// the pairing ended, never lands: not the room pause, not a `show-*`
    /// command. Covers the socket already closed by Revoke (no longer
    /// registered) and the pairing gone with the socket still open (expiry
    /// before its timer fires).
    #[tokio::test(flavor = "current_thread")]
    async fn pr165_a_gm_device_frame_admitted_before_its_pairing_ends_never_lands() {
        for frame in [r#"{"type":"set-paused","paused":true}"#, r#"{"type":"show-start"}"#] {
            for close_sockets in [true, false] {
                let dir = tempfile::tempdir().unwrap();
                let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
                let now = std::time::Instant::now();
                let (_, device) = state.gm_devices.redeem("t", &state.gm_devices.start(now).unwrap(), "", "192.168.1.5", now).unwrap();
                let (conn, _rx, _) = connect_as(&state, Channel::Gm, None, None, Some(device)).await.unwrap();
                // The frame is admitted, then waits on the store (its roster / deck read)...
                let store = state.store.lock().await;
                let st = state.clone();
                let task = tokio::spawn(async move { handle_device_frame(&st, conn, Channel::Gm, device, frame).await });
                for _ in 0..32 {
                    tokio::task::yield_now().await;
                }
                assert!(!task.is_finished(), "{frame}: the frame is parked mid-command");
                // ...while the pairing ends (Revoke: drop it, then close its sockets).
                assert!(state.gm_devices.revoke(device));
                if close_sockets {
                    close_gm_device_sockets(&state, device).await;
                }
                drop(store);
                task.await.unwrap();
                let l = state.lobby.state.lock().await;
                assert!(!l.paused, "{frame} (sockets closed: {close_sockets}): a revoked device never pauses the room");
                assert_eq!(l.show.phase(), ShowPhase::Lobby, "{frame} (sockets closed: {close_sockets}): nor moves the show");
                assert!(!l.conns.contains_key(&conn), "{frame} (sockets closed: {close_sockets}): and its socket is closed");
                drop(l);
                // The HTTP room change (`POST /api/gm/room-code/rotate`) admitted before the revoke is refused the same way.
                let code = state.join.code();
                let v = room_version(&state).await;
                assert_eq!(rotate_join_code_as(&state, Some(device), v).await, Err(RotateRefusal::Unpaired));
                assert_eq!(state.join.code(), code, "a revoked device never rotates the room code");
            }
        }
    }

    /// Revoke ends the pairing and closes the device's sockets in the
    /// lobby critical section a GM command is admitted and applied in.
    #[tokio::test]
    async fn pr165_revoke_ends_the_pairing_and_closes_its_sockets_under_the_lobby_lock() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let now = std::time::Instant::now();
        let (_, device) = state.gm_devices.redeem("t", &state.gm_devices.start(now).unwrap(), "", "192.168.1.5", now).unwrap();
        let (conn, _rx, _) = connect_as(&state, Channel::Gm, None, None, Some(device)).await.unwrap();
        let (laptop, _laptop_rx, _) = connect_as(&state, Channel::Gm, None, None, None).await.unwrap();
        let applying = state.lobby.state.lock().await;
        let st = state.clone();
        let revoke = tokio::spawn(async move { revoke_gm_device(&st, device).await });
        tokio::task::yield_now().await;
        assert!(state.gm_devices.is_paired(device), "the revoke waits for the command holding the lobby lock");
        drop(applying);
        assert!(revoke.await.unwrap());
        assert!(!state.gm_devices.is_paired(device));
        let l = state.lobby.state.lock().await;
        assert!(!l.conns.contains_key(&conn) && l.conns.contains_key(&laptop), "only the device's socket closed");
    }

    #[test]
    fn ping_budget_allows_a_burst_then_one_per_refill() {
        let t0 = std::time::Instant::now();
        let mut b = PingBudget::new(t0);
        for _ in 0..PING_BURST {
            assert!(b.allow(t0));
        }
        assert!(!b.allow(t0));
        assert!(!b.allow(t0 + PING_REFILL / 2));
        assert!(b.allow(t0 + PING_REFILL), "one refilled");
        assert!(!b.allow(t0 + PING_REFILL));
        // A long quiet spell refills to the burst, never past it.
        let later = t0 + PING_REFILL * 1_000;
        for _ in 0..PING_BURST {
            assert!(b.allow(later));
        }
        assert!(!b.allow(later));
        // The phone's own 5 s cadence is never refused.
        let mut b = PingBudget::new(t0);
        for i in 0..100u32 {
            assert!(b.allow(t0 + std::time::Duration::from_secs(5) * i), "ping {i}");
        }
    }

    #[test]
    fn ping_ts_reads_only_heartbeat_frames() {
        assert_eq!(ping_ts(r#"{"type":"ping","ts":12.5}"#).and_then(|n| n.as_f64()), Some(12.5));
        assert_eq!(ping_ts(r#"{"type":"ping","ts":3}"#).and_then(|n| n.as_u64()), Some(3));
        assert_eq!(ping_ts(r#"{"type":"ping"}"#), None);
        assert_eq!(ping_ts(r#"{"type":"ping","ts":"x"}"#), None);
        assert_eq!(ping_ts(r#"{"type":"jump"}"#), None);
        assert_eq!(ping_ts(r#"{"type":"show-ping","ts":1}"#), None);
        assert_eq!(ping_ts("not json"), None);
    }

    /// Phones send integer milliseconds, so the echoed `ts` must
    /// come back bit-for-bit (the phone matches its pong with `===`).
    #[test]
    fn integer_ping_ts_round_trips_exactly() {
        for ts in [0u64, 5_000, 123_457, 1_733_456_789_012, (1u64 << 53) - 1] {
            let echoed = ping_ts(&format!(r#"{{"type":"ping","ts":{ts}}}"#)).expect("a ping");
            let wire = serde_json::to_string(&RoomServerMessage::Pong { ts: echoed }).unwrap();
            assert!(wire.ends_with(&format!(r#""ts":{ts}}}"#)), "{wire}");
        }
    }

    /// Guest phones stop reconnecting on exactly this kick reason, so the two copies must agree.
    #[test]
    fn the_rotation_kick_reason_matches_the_typescript_constant() {
        let ts = include_str!("../../../packages/protocol/src/lobby.ts");
        let line = format!("export const KICK_REASON_CODE_ROTATED = \"{KICK_REASON_CODE_ROTATED}\";");
        assert!(ts.contains(&line), "packages/protocol/src/lobby.ts must contain: {line}");
    }

    #[test]
    fn wire_names_match_the_typescript_contract() {
        assert_eq!(serde_json::to_value(RoomPhase::Act2FreezeFrame).unwrap(), "act-2-freeze-frame");
        assert_eq!(serde_json::to_value(RoomPhase::FinaleAwards).unwrap(), "finale-awards");
        assert_eq!(serde_json::to_value(SoundboardClipId::MegaRip).unwrap(), "mega-rip");
        let m: RoomClientMessage = serde_json::from_value(json!({"type": "join-seat", "memberId": "a"})).unwrap();
        assert!(matches!(m, RoomClientMessage::JoinSeat { member_id, device_key: None } if member_id == "a"));
        let m: RoomClientMessage = serde_json::from_value(json!({"type": "join-guest", "name": "Zed", "bodyColor": "mint"})).unwrap();
        assert!(matches!(m, RoomClientMessage::JoinGuest { body_color: Some(ToyColorId::Mint), hat: None, .. }));
        assert!(serde_json::from_value::<RoomClientMessage>(json!({"type": "leave-seat"})).is_ok());
        for gm_only in ["set-qr-snapped", "play-sfx", "kick-player", "unstick-all", "add-guest", "set-phase"] {
            assert!(serde_json::from_value::<RoomClientMessage>(json!({"type": gm_only, "snapped": true, "clip": "toot", "memberId": "a", "name": "x", "phase": "lobby"})).is_err(), "{gm_only}");
        }
        let v = serde_json::to_value(RoomServerMessage::CooldownRejected { kind: LobbyEmoteKind::Toot, remaining_ms: 5 }).unwrap();
        assert_eq!(v, json!({"type": "cooldown-rejected", "kind": "toot", "remainingMs": 5}));
        let v = serde_json::to_value(RoomServerMessage::SeatAssigned { member_id: "a".into(), name: "A".into(), is_guest: true }).unwrap();
        assert_eq!(v, json!({"type": "seat-assigned", "memberId": "a", "name": "A", "isGuest": true}));
        assert_eq!(serde_json::to_value(RoomServerMessage::UnstickAll).unwrap(), json!({"type": "unstick-all"}));
    }

    /// DER-123: `show-host-key` on the wire (`HostKey` in packages/protocol/src/show.ts).
    #[test]
    fn host_key_wire_shape() {
        let key = crate::show::HostKey {
            version: 4,
            phase: ShowPhase::Act3HotSeat,
            round_id: Some("r".into()),
            feud: None,
            jeopardy: Some(crate::show::HostJeopardyAnswer { category: 1, row: 2, value: 600, answer: "Pops".into() }),
        };
        let v = serde_json::to_value(RoomServerMessage::ShowHostKey { key: Box::new(key), rev: 9 }).unwrap();
        assert_eq!(
            v,
            json!({"type": "show-host-key", "rev": 9, "key": {"version": 4, "phase": "act3_hot_seat", "roundId": "r", "jeopardy": {"category": 1, "row": 2, "value": 600, "answer": "Pops"}}})
        );
    }

    #[test]
    fn frame_gate_drops_frames_older_than_what_was_sent() {
        let show = |rev| RoomServerMessage::ShowState { show: Box::new(ShowEngine::default().public_snapshot()), rev };
        let cues = |rev| RoomServerMessage::ShowHostCues { cues: Box::new(ShowEngine::default().host_cues()), rev };
        let mut g = FrameGate::default();
        // Connect: the opening snapshot/cues are at rev 7 (built fresh).
        assert!(g.admit(&show(7), true));
        assert!(g.admit(&cues(7), true));
        // The backlog queued before the snapshot was taken: dropped.
        assert!(!g.admit(&show(5), false));
        assert!(!g.admit(&show(7), false), "same rev: the snapshot already covered it");
        assert!(!g.admit(&cues(6), false));
        // Newer frames flow in order, per kind.
        assert!(g.admit(&show(8), false));
        assert!(g.admit(&cues(9), false));
        assert!(g.admit(&show(10), false));
        assert!(!g.admit(&show(9), false), "a stale `hello` reply after a newer broadcast");
        // A lag resync is fresh and always sent; the older backlog then drops.
        assert!(g.admit(&show(10), true));
        assert!(!g.admit(&show(10), false));
        // Frames that carry no state always pass.
        assert!(g.admit(&RoomServerMessage::Pong { ts: 1.into() }, false));
        assert!(g.admit(&RoomServerMessage::Kicked { reason: "x".into() }, false));
    }

    #[test]
    fn guest_names_are_trimmed_and_bounded() {
        assert_eq!(valid_guest_name("  Zed  ").as_deref(), Some("Zed"));
        assert!(valid_guest_name("   ").is_none());
        assert!(valid_guest_name(&"x".repeat(25)).is_none());
        assert!(valid_guest_name(&"é".repeat(24)).is_some());
        assert!(valid_guest_name("a\u{7}b").is_none());
    }

    #[test]
    fn origin_check() {
        let h = |o: &str| {
            let mut m = HeaderMap::new();
            m.insert(header::ORIGIN, o.parse().unwrap());
            m
        };
        assert!(origin_allowed(&HeaderMap::new()));
        assert!(origin_allowed(&h("http://localhost:5173")));
        assert!(origin_allowed(&h("http://192.168.1.20:3001")));
        assert!(!origin_allowed(&h("https://evil.example")));
        assert!(!origin_allowed(&h("null")));
        assert!(!origin_allowed(&h("http://family.trycloudflare.com")));
    }

    #[test]
    fn guest_origin_must_be_the_same_origin() {
        let h = |origin: Option<&str>, host: &str| {
            let mut m = HeaderMap::new();
            m.insert(header::HOST, host.parse().unwrap());
            if let Some(o) = origin {
                m.insert(header::ORIGIN, o.parse().unwrap());
            }
            m
        };
        assert!(same_origin(&h(None, "family.trycloudflare.com")));
        assert!(same_origin(&h(Some("https://family.trycloudflare.com"), "family.trycloudflare.com")));
        assert!(same_origin(&h(Some("https://Family.TryCloudflare.com"), "family.trycloudflare.com")));
        assert!(same_origin(&h(Some("http://10.0.0.5:3002"), "10.0.0.5:3002")));
        assert!(!same_origin(&h(Some("https://evil.example"), "family.trycloudflare.com")));
        assert!(!same_origin(&h(Some("https://family.trycloudflare.com.evil.example"), "family.trycloudflare.com")));
        assert!(!same_origin(&h(Some("null"), "family.trycloudflare.com")));
        assert!(!same_origin(&h(Some("http://10.0.0.5:3001"), "10.0.0.5:3002")));
    }

    #[test]
    fn device_keys_are_bounded_and_parse_from_the_wire() {
        assert!(valid_device_key("0123456789abcdef"));
        assert!(valid_device_key(&"a".repeat(64)));
        assert!(!valid_device_key("short"));
        assert!(!valid_device_key(&"a".repeat(65)));
        assert!(!valid_device_key("0123456789abcdef with space"));
        let m: RoomClientMessage = serde_json::from_value(json!({"type": "join-seat", "memberId": "a", "deviceKey": "k".repeat(20)})).unwrap();
        assert!(matches!(m, RoomClientMessage::JoinSeat { device_key: Some(k), .. } if k.len() == 20));
    }
}
