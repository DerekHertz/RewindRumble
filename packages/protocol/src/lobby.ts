/**
 * Phase 2 live-room contract: `/ws/room` (TV + player phones), `/ws/gm` (GM remote)
 * and `GET /api/room/info`. All three are served ONLY on the GM listener
 * (port 3001) behind the tunnel guard; the submit port (3002) returns 404.
 * Rust (`crates/server/src/lobby.rs`) serializes the same camelCase JSON.
 */

import type { AvatarConfig, ToyColorId, ToyHatId } from "./index";
import type { ShowGmClientMessage, ShowRoomClientMessage, ShowServerMessage, ShowStateSnapshot } from "./show";

export type RoomPhase =
  | "lobby"
  | "act-1-receipts"
  | "act-2-freeze-frame"
  | "act-3-survey"
  | "act-4-coop"
  | "act-5-goal-bingo"
  | "finale-awards";

export type SoundboardClipId = "toot" | "mega-rip" | "rimshot" | "airhorn" | "dramatic" | "applause";

export type LobbyEmoteKind = "honk" | "confetti" | "toot" | "mega-rip" | "tomato";

export interface LobbyPlayer {
  memberId: string;
  name: string;
  isGuest: boolean;
  avatar: AvatarConfig;
  connected: boolean;
  /** ISO timestamp of the current connection's claim, `null` while disconnected */
  connectedAt: string | null;
  /** Wall-clock epoch ms when this seat's next `toot` is allowed (0 = ready) */
  tootCooldownUntilMs: number;
  /** Which phone holds the seat (new on every change of hands); `kick-player` names it. */
  occupant: number;
}

export interface LobbyRosterChoice {
  memberId: string;
  name: string;
  avatar: AvatarConfig;
  connected: boolean;
}

export interface LobbySnapshot {
  eventTitle: string;
  year: number;
  phase: RoomPhase;
  paused: boolean;
  tvMuted: boolean;
  qrSnapped: boolean;
  /**
   * Bumped by every applied room command (QR snap, kick, add guest, new join code). Those carry the
   * `roomVersion` they were tapped against as `expectVersion` and are refused (`stale_version`) once it moved.
   */
  roomVersion: number;
  /**
   * DER-180: bumped by every applied pause or resume. The host phone's `set-paused` carries it as
   * `expectVersion`, so a pause never makes a pending Add Guest or New Join Code stale.
   */
  pauseVersion: number;
  /** LAN URL phones scan to open `/play` (port 3001) */
  joinUrl: string;
  /** Seats claimed this session (roster members, connected or not, then guests) */
  players: LobbyPlayer[];
  /** Every Phase 1 family member, for the "who are you?" picker */
  rosterChoices: LobbyRosterChoice[];
  /** The live show (Phase 3/4), spoiler-safe. `phase` above is derived from it. */
  showState: ShowStateSnapshot;
}

/** Messages a TV or player phone may send on `/ws/room`. */
export type RoomClientMessage =
  | { type: "hello"; role: "tv" | "player" }
  /**
   * `deviceKey` (#131): this phone's random key (16–64 of `[A-Za-z0-9_-]`, kept in its storage). Over the
   * public link (guest listener) a seat another socket holds goes only to the phone that claimed it with
   * the same key; anyone else gets `error` `seat_taken`. On the home Wi-Fi the newest claimant still wins.
   */
  | { type: "join-seat"; memberId: string; deviceKey?: string }
  /**
   * PR #161: a guest phone coming back after a blip names its old seat (`memberId`) and device key, and gets the
   * same seat (and its ending) back while the server's seat grace holds it.
   */
  | { type: "join-guest"; name: string; bodyColor?: ToyColorId; hat?: ToyHatId; memberId?: string; deviceKey?: string }
  | { type: "leave-seat" }
  | { type: "move"; x: number; y: number }
  | { type: "jump" }
  | { type: "emote"; kind: LobbyEmoteKind }
  | { type: "swap-hat"; hat: ToyHatId }
  | { type: "ping"; ts: number }
  | ShowRoomClientMessage;

/** Messages the GM remote may send on `/ws/gm` (never accepted on `/ws/room`). */
export type GmClientMessage =
  | { type: "set-qr-snapped"; snapped: boolean; expectVersion: number }
  | { type: "set-phase"; phase: RoomPhase }
  | { type: "set-paused"; paused: boolean }
  | { type: "set-tv-muted"; muted: boolean }
  | { type: "unstick-all" }
  | { type: "play-sfx"; clip: SoundboardClipId }
  /** `occupant`: the seat's `occupant` from the same snapshot, so a late kick never removes a newer phone. */
  | { type: "kick-player"; memberId: string; occupant: number; expectVersion: number }
  | { type: "add-guest"; name: string; expectVersion: number }
  | { type: "ping"; ts: number }
  | ShowGmClientMessage;

export type RoomServerMessage =
  /** `rev`: room revision (see `ShowServerMessage`); higher is newer. */
  | { type: "snapshot"; room: LobbySnapshot; rev: number }
  | { type: "seat-assigned"; memberId: string; name: string; isGuest: boolean }
  | { type: "player-move"; memberId: string; x: number; y: number }
  | { type: "player-jump"; memberId: string }
  | { type: "player-emote"; memberId: string; name: string; kind: LobbyEmoteKind; cooldownMs: number }
  | { type: "player-hat"; memberId: string; hat: ToyHatId }
  | { type: "qr-snapped"; snapped: boolean; yeet: boolean }
  | { type: "unstick-all" }
  | { type: "sfx"; clip: SoundboardClipId }
  | { type: "kicked"; reason: string }
  | { type: "cooldown-rejected"; kind: LobbyEmoteKind; remainingMs: number }
  /**
   * `missionVisit`: set only on a refused squad action (`show-coop-input` stage `switchboard`), echoing
   * the visit that action named, so a phone can drop an error about a visit that is already over.
   */
  | { type: "error"; code: string; message: string; missionVisit?: number }
  | { type: "pong"; ts: number }
  | ShowServerMessage;

/**
 * `GET /api/gm/room-code` and `POST /api/gm/room-code/rotate` (#131, GM listener only, behind `gm_guard`).
 * `code` opens `/play`, `/api/room/info` and `/ws/room` on the guest listener as `?room=<code>`; rotating it
 * closes every phone that came in through the public link. `publicBaseUrl` is `RR_PUBLIC_BASE_URL`
 * (`null` = LAN only, and `joinUrl` is the home-network `/play`); a self-probed quick tunnel (#133) overrides it.
 */
export interface RoomCodeInfo {
  code: string;
  joinUrl: string;
  publicBaseUrl: string | null;
  guestPlayPath: string;
  /** #133: the supervised quick tunnel (GM Studio's public-link pill). */
  tunnel: TunnelStatus;
  /** The room's `roomVersion`: New Join Code sends it as `expectVersion` (`409 stale_version` once it moved). */
  roomVersion: number;
}

/**
 * #133 supervised quick tunnel (`RR_QUICK_TUNNEL=1`). `public`: self-probed, `publicUrl` is the live public
 * base and the TV QR uses it. `connecting`: enabled but starting, unready, probing or restarting (the TV QR
 * is on the LAN URL). `fixed`: no quick tunnel, but `RR_PUBLIC_BASE_URL` is set and `publicUrl` is that base.
 * `off`: no public link at all. Quick-tunnel URLs are never used for `/submit` invites.
 */
export interface TunnelStatus {
  state: "off" | "connecting" | "public" | "fixed";
  publicUrl: string | null;
  detail: string | null;
  launches: number;
}

/**
 * `kicked.reason` sent to every phone that came in through the public link when the GM rotates the join
 * code (#131). A phone that receives it stops reconnecting: its link is out of date (#137 round 1).
 */
export const KICK_REASON_CODE_ROTATED = "The join code changed. Scan the QR on the TV again";

export interface ScrapbookPhoto {
  id: string;
  url: string;
  caption: string;
  happenedAt?: string;
}

export interface ScrapbookResponse {
  photos: ScrapbookPhoto[];
}
