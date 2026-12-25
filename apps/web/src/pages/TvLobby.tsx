import { LobbyLore } from "../components/lobby/LoreVault";
import { LobbyScrapbook, useScrapbook } from "../components/lobby/LobbyScrapbook";
import { shouldHeckleGlass } from "../components/lobby/tomatoMath";
import { tomatoSplatDataUrl } from "../components/lobby/tomatoSplat";
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { BingoSpotlight, LobbyPlayer, LobbySnapshot, RoomServerMessage, ShowReaction, ShowStateSnapshot, SoundboardClipId, ToyHatId } from "@rewind-rumble/protocol";
import { MUSIC_TRACKS, SFX_ATTRIBUTION_SOURCES, sfxEngine, StickerAvatar, useArcadeSfx, useMusic, type ArcadeSfxName, type MusicMood, type PlayOptions } from "@rewind-rumble/design-system";
import { Clapperboard, Music, Trophy, Volume2, VolumeX } from "lucide-react";
import { clipSfx, longestRider, pushFeed, updateRiders, type FeedEntry, type QrMorphState } from "../lib/lobbyMath";
import { shortYear, useRoomChannel } from "../lib/roomSocket";
import { hasWebGL } from "../lib/toyFace";
import { MiniQr } from "../components/lobby/MiniQr";
import { YeetRouter } from "../components/lobby/yeetWindup";
import type { LobbySceneHandle } from "../components/lobby/sceneTypes";
import { CLIP_SIGNAL_EVENT, stageCueFor, type ClipSignal } from "../kit3d/sets/cue";
import { NO_PHOTO, PhotoFrame } from "../components/lobby/photoFrame";
import { actTitle, isActShow, openRound, revealOf, tvStageFor, type ActShow } from "../acts/registry";
import type { LobbyMember, TvReactionBurst } from "../acts/types";
import { musicMoodFor, RoundTimerPill, useTimerUrgent } from "../acts/roundTimer";
import { feudCue, feudSfx, jeopardyCue, jeopardySfx, type FeudCue, type JeopardyCue } from "../acts/hotSeat/model";
import { rowHit, rowHitSfx } from "../acts/wrappedBingo/model";
import "./TvLobby.css";

const LobbyScene = lazy(() => import("../components/lobby/LobbyScene"));

export function tvFallbackMode({ inAct, qrSnapped, recovering }: { inAct: boolean; qrSnapped: boolean; recovering: boolean }) {
  return recovering || (inAct && !qrSnapped) ? "backdrop" : "qr";
}

const MAX_RECOVERIES = 3;
const RECOVERY_WINDOW_MS = 60_000;
const REMOUNT_DELAY_MS = 350;
const CONTEXT_LOST_REMOUNT_MS = 1_800;

/** Share one rolling budget across boundary errors and contexts that didn't restore in place. */
export class SceneRecovery {
  private attempts: number[] = [];
  private pending: { kind: "context" | "error"; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(
    private readonly actions: { supported: () => boolean; fallback: (recovering: boolean) => void; remount: () => void },
    private readonly clock = { now: () => performance.now(), setTimeout, clearTimeout },
  ) {}

  private takeAttempt() {
    const now = this.clock.now();
    this.attempts = this.attempts.filter(at => now - at < RECOVERY_WINDOW_MS);
    if (this.attempts.length >= MAX_RECOVERIES || !this.actions.supported()) return false;
    this.attempts.push(now);
    return true;
  }

  sceneError = () => {
    if (this.pending?.kind === "error") return;
    this.dispose();
    const retry = this.takeAttempt();
    this.actions.fallback(retry);
    if (!retry) return;
    const { setTimeout } = this.clock;
    const timer = setTimeout(() => {
      this.pending = null;
      this.actions.remount();
    }, REMOUNT_DELAY_MS);
    this.pending = { kind: "error", timer };
  };

  contextLost = () => {
    if (this.pending) return;
    const { setTimeout } = this.clock;
    const timer = setTimeout(() => {
      this.pending = null;
      if (this.takeAttempt()) this.actions.remount();
      else this.actions.fallback(false);
    }, CONTEXT_LOST_REMOUNT_MS);
    this.pending = { kind: "context", timer };
  };

  contextRestored = () => {
    if (this.pending?.kind === "context") this.dispose();
  };

  dispose() {
    const { clearTimeout } = this.clock;
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
  }
}

class SceneBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.warn("3D lobby scene failed", err);
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Seats that get a chibi: everyone connected plus GM-added guests. */
function spawnable(room: LobbySnapshot | null, hats: ReadonlyMap<string, ToyHatId>): LobbyPlayer[] {
  if (!room) return [];
  return room.players
    .filter((p) => p.connected || p.isGuest)
    .map((p) => {
      const hat = hats.get(p.memberId);
      return hat && hat !== p.avatar.hat ? { ...p, avatar: { ...p.avatar, hat } } : p;
    });
}

const REACTION_TEXT: Record<ShowReaction, string> = {
  crushed_it: "says they crushed it",
  next_year: "says next year, for sure",
  goalpost_move: "calls goalpost moving!",
  applause: "is applauding",
};
/** How long a reaction burst stays in the stage's `reactions` list. */
const REACTION_TTL_MS = 4000;
const MAX_REACTIONS = 12;

/** The header's second line: what the room should be doing right now (the stage shows the round). */
function stepLabel(show: ActShow): string {
  if (show.step === "intro") return "Starting";
  if (revealOf(show)) return "The reveal";
  if (openRound(show)) return "Answer on your phone!";
  return "Live";
}

/** The top of the leaderboard, as a pill along the bottom of the TV. */
function Scoreboard({ show, room }: { show: ActShow; room: LobbySnapshot }) {
  const rows = Object.entries(show.scores)
    .filter(([, pts]) => pts > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const face = (id: string) => room.players.find((p) => p.memberId === id) ?? room.rosterChoices.find((c) => c.memberId === id);
  return (
    <div className="rr-tv-scores rr-tv-card" data-testid="tv-scoreboard" data-count={rows.length}>
      <Trophy aria-hidden size={26} strokeWidth={2.5} className="rr-tv-scores-icon" />
      {rows.length === 0 ? (
        <span className="rr-tv-scores-empty">Everyone's on 0. Anything can happen.</span>
      ) : (
        <ol aria-label="Leaderboard">
          {rows.map(([id, pts], i) => {
            const who = face(id);
            return (
              <li key={id} className={i === 0 ? "is-lead" : undefined}>
                <StickerAvatar name={who?.name ?? "Guest"} imageUrl={who?.avatar.selfieUrl} color={who?.avatar.bodyColor ?? "sky"} hat={who?.avatar.hat ?? "none"} size={34} />
                <span className="rr-tv-scores-name">{who?.name ?? "Guest"}</span>
                <b>{pts.toLocaleString()}</b>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** D-25: what the TV plays, `null` (fade out) while the GM has muted the TV. */
export function tvMusicMood(show: Parameters<typeof musicMoodFor>[0], tvMuted: boolean): MusicMood | null {
  return tvMuted ? null : musicMoodFor(show);
}

export function tvCreditMood(show: Parameters<typeof musicMoodFor>[0]): MusicMood {
  return musicMoodFor(show);
}

/** CC BY 4.0 credit line for a track: title, author, source and license (TASL). */
export function shortCredit(mood: MusicMood): string {
  const t = MUSIC_TRACKS[mood];
  return `“${t.title}” — ${t.artist} (incompetech.com) · ${t.license}`;
}

/**
 * The GM's /tv mute as seen by sounds: each mute starts a new epoch, so a press made before it stays
 * cancelled even if the GM unmutes before its clip has decoded. Fed every room snapshot.
 */
export class TvMuteGate {
  private muted = false;
  private epoch = 0;
  observe(muted: boolean) {
    if (muted && !this.muted) this.epoch++;
    this.muted = muted;
  }
  /** Whether a sound may play now; the returned check says whether a press made now may still sound later. */
  press(): (() => boolean) | null {
    if (this.muted) return null;
    const epoch = this.epoch;
    return () => !this.muted && this.epoch === epoch;
  }
}

/**
 * Plays a /tv sound unless the GM has muted the TV. The engine asks again when a held comedy press could
 * finally start, so a mute while its clip is still decoding (even one undone since) keeps it silent.
 */
export function playTvSfx(name: ArcadeSfxName, mute: TvMuteGate, play: (name: ArcadeSfxName, opts?: PlayOptions) => void = sfxEngine.play, opts: Omit<PlayOptions, "canSound"> = {}) {
  const canSound = mute.press();
  if (canSound) play(name, { ...opts, canSound });
}

/**
 * Every bundled track, plus the CC BY 4.0 sound effects (the Kevin MacLeod hits behind the GM's Dramatic pad),
 * in one compact TASL line (title, author, source, license + link) for the lobby. The other effects are CC0
 * and listed in CREDITS.md.
 */
export function allCredits(): string {
  const tracks = Object.values(MUSIC_TRACKS);
  const artists = [...new Set(tracks.map((t) => t.artist))].join(", ");
  const licenses = [...new Set(tracks.map((t) => `${t.license} (${t.licenseUrl.replace(/^https?:\/\//, "")})`))].join(", ");
  const music = `Music: ${tracks.map((t) => `“${t.title}”`).join(" · ")} by ${artists} (incompetech.com), licensed under ${licenses}`;
  const sfxArtists = [...new Set(SFX_ATTRIBUTION_SOURCES.map((s) => `${s.author} (${s.site})`))].join(", ");
  const sfxLicenses = [...new Set(SFX_ATTRIBUTION_SOURCES.map((s) => `${s.license} (${s.licenseUrl.replace(/^https?:\/\//, "")})`))].join(", ");
  const sfx = `Sound effects: ${SFX_ATTRIBUTION_SOURCES.map((s) => `“${s.title}”`).join(" · ")} by ${sfxArtists}, licensed under ${sfxLicenses}; other effects CC0`;
  return `${music}. ${sfx}`;
}

/**
 * DER-16: the lobby's full credits as a slim collapsed line (artists + license stay readable on screen); a click
 * opens every track's and effect's full TASL attribution.
 */
export function MusicCredits() {
  const artists = [...new Set(Object.values(MUSIC_TRACKS).map((t) => t.artist))].join(", ");
  const licenses = [...new Set(Object.values(MUSIC_TRACKS).map((t) => t.license))].join(", ");
  return (
    <details className="rr-tv-music-credits-all" data-testid="tv-music-credits-all">
      <summary>
        🎵 Music by {artists} · {licenses} · credits
      </summary>
      <p>{allCredits()}</p>
    </details>
  );
}

/**
 * D-25 TV sound bar: the audio-unlock hint (also when the browser blocked the music), the music
 * mute/volume (separate from the GM's SFX mute) and the CC BY 4.0 credit for the track playing. The lobby
 * also lists every track's full attribution.
 */
function TvSoundBar({ creditMood, tvMuted, sfxUnlocked, credit, fullCredits }: { creditMood: MusicMood; tvMuted: boolean; sfxUnlocked: boolean; credit: boolean; fullCredits: boolean }) {
  const music = useMusic();
  const needsTap = !tvMuted && (!sfxUnlocked || music.blocked);
  return (
    <div className="rr-tv-soundbar" data-testid="tv-soundbar" data-music-mood={music.mood ?? "none"} data-music-muted={String(music.muted)} data-music-blocked={String(music.blocked)}>
      {/* The music row leads, so the unlock hint vanishing on the first click never shifts it mid-click. */}
      <div className="rr-tv-music" role="group" aria-label="Show music">
        <button type="button" className={`rr-tv-music-toggle${music.muted ? " is-off" : ""}`} data-testid="tv-music-toggle" aria-pressed={!music.muted} onClick={music.toggleMuted}>
          {music.muted ? <VolumeX size={16} strokeWidth={2.5} aria-hidden /> : <Music size={16} strokeWidth={2.5} aria-hidden />}
          {music.muted ? "Music off" : "Music"}
        </button>
        <input
          type="range"
          className="rr-tv-music-volume"
          data-testid="tv-music-volume"
          aria-label="Music volume"
          min={0}
          max={1}
          step={0.05}
          value={music.volume}
          disabled={music.muted}
          onChange={(e) => music.setVolume(Number(e.target.value))}
        />
        {credit && (
          <span className="rr-tv-music-credit" data-testid="tv-music-credits" title={MUSIC_TRACKS[creditMood].attribution}>
            🎵 {shortCredit(creditMood)}
          </span>
        )}
      </div>
      {needsTap && (
        <button
          type="button"
          className="rr-tv-unlock"
          data-testid="tv-unlock-sound"
          onClick={() => {
            sfxEngine.unlock();
            music.unlock();
          }}
        >
          <Volume2 size={18} strokeWidth={2.5} aria-hidden /> {sfxUnlocked ? "Click to start the show music" : "Click anywhere to unlock TV sound"}
        </button>
      )}
      {tvMuted && (
        <div className="rr-tv-unlock is-muted">
          <VolumeX size={18} strokeWidth={2.5} aria-hidden /> TV sound muted by the GM
        </div>
      )}
      {fullCredits && <MusicCredits />}
    </div>
  );
}

/** A phase whose act module isn't registered yet still gets a clean card. */
function ActReady({ title }: { title: string }) {
  return (
    <section className="rr-act rr-act-ready" data-testid="tv-act-ready">
      <div className="rr-act-intro">
        <Clapperboard aria-hidden className="rr-act-intro-icon" strokeWidth={2.25} />
        <h2 className="rr-act-intro-title">{title}</h2>
        <p className="rr-act-intro-copy">This act is ready backstage. Keep messing around on the island!</p>
      </div>
    </section>
  );
}

function PeopleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden stroke="currentColor" strokeWidth={2}>
      <circle cx="9" cy="8" r="4" />
      <path d="M2 21c0-4 3-7 7-7s7 3 7 7z" />
      <circle cx="17" cy="9" r="3" />
      <path d="M17 14c3 0 5 2.5 5 6h-4" />
    </svg>
  );
}

export function livePickCount(show: ShowStateSnapshot | null | undefined): number {
  return show?.livePicks ? Object.keys(show.livePicks).length : 0;
}

/**
 * D-26 deck tier: the TV sizes the island for everyone who can join (the whole roster plus seated guests), not
 * only who has scanned in yet, so a 28-person family gets the grand deck before the first phone connects.
 */
export function expectedPlayers(room: Pick<LobbySnapshot, "rosterChoices" | "players"> | null | undefined): number | undefined {
  if (!room) return undefined;
  return room.rosterChoices.length + room.players.filter((p) => p.isGuest).length;
}

/** The lobby roster dock shows at most this many chips, so it stays two rows high and never climbs over the island. */
export const DOCK_MAX_CHIPS = 8;
/** Compact dock columns (`.rr-tv-dock.is-compact .rr-tv-dock-chips` in TvLobby.css): 8 chips make exactly 2 rows. */
export const DOCK_COLUMNS = 4;

/**
 * Which seats get a chip in the lobby dock. A roster that fits keeps its order. A bigger one shows who is here
 * first (stable within each group) and folds the rest into a `+N more` badge; the header pill keeps the exact
 * online / total count.
 */
export function dockSeats<T extends { connected: boolean }>(seats: readonly T[], max = DOCK_MAX_CHIPS): { shown: T[]; extra: number } {
  if (seats.length <= max) return { shown: [...seats], extra: 0 };
  const ordered = [...seats.filter((s) => s.connected), ...seats.filter((s) => !s.connected)];
  return { shown: ordered.slice(0, max), extra: seats.length - max };
}

/** D-28: one squished chibi sticker face slapped onto the TV glass after a yeet. */
export interface ScreenSplat {
  key: number;
  memberId: string;
  name: string;
  avatar: LobbyPlayer["avatar"];
}
/** At most this many faces splat per yeet (more would crowd the glass). */
export const MAX_SPLATS = 2;
/** How long the splat gag runs (slam, squeak-slide down the glass, fade), including the second face's delay. */
export const SPLAT_MS = 2100;

/** Who splats onto the glass: the first `MAX_SPLATS` launched seats the room still knows about. */
export function splatsFor(memberIds: readonly string[], players: readonly LobbyPlayer[], seq: number): ScreenSplat[] {
  return memberIds
    .flatMap((id) => {
      const p = players.find((q) => q.memberId === id);
      return p ? [p] : [];
    })
    .slice(0, MAX_SPLATS)
    .map((p, i) => ({ key: seq * 10 + i, memberId: p.memberId, name: p.name, avatar: p.avatar }));
}

type TomatoGlassSplat = { id: number; name: string };

export class TomatoGlass {
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private active: TomatoGlassSplat[] = [];
  private snapped = false;
  private seq = 0;

  constructor(private readonly render: (items: TomatoGlassSplat[]) => void) {}

  private later(ms: number, fn: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  snap(value: boolean) {
    this.snapped = value;
    if (value) {
      this.dispose();
      this.render([]);
    }
  }

  dispose() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.active = [];
  }

  lob(name: string, instant: boolean, impact: () => void) {
    if (this.snapped) return false;
    const land = () => {
      const id = ++this.seq;
      this.active = [...this.active.slice(-7), { id, name }];
      this.render(this.active);
      impact();
      this.later(3200, () => {
        this.active = this.active.filter(item => item.id !== id);
        this.render(this.active);
      });
    };
    if (instant) land();
    else this.later(320, land);
    return true;
  }
}

function TomatoScreenSplats({ items }: { items: TomatoGlassSplat[] }) {
  return (
    <div className="rr-tomato-screen" data-testid="tv-tomato-splats" aria-hidden>
      {items.map(({id,name}) => (
        <div key={id} style={{left: `${16 + id * 37 % 68}%`, top: `${20 + id * 23 % 48}%`}}>
          <img src={tomatoSplatDataUrl()} alt="" />
          <span>🍅 {name}</span>
        </div>
      ))}
    </div>
  );
}

export class SplatGag {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private snapped = false;
  private showing = false;

  constructor(
    private readonly set: (splats: ScreenSplat[]) => void,
    private readonly ms = SPLAT_MS,
  ) {}

  /** Mirror the QR snap: a release clears the glass immediately. */
  qrSnapped(snapped: boolean): void {
    this.snapped = snapped;
    if (!snapped) this.clear();
  }

  /** A launch splats `faces` (only while the QR is still snapped: a released snap launched nobody). */
  show(faces: ScreenSplat[]): void {
    if (!this.snapped || faces.length === 0) return;
    this.cancel();
    this.showing = true;
    this.set(faces);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.clear();
    }, this.ms);
  }

  clear(): void {
    this.cancel();
    if (!this.showing) return;
    this.showing = false;
    this.set([]);
  }

  dispose(): void {
    this.cancel();
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * D-28 Smash-style SPLAT!: launched chibis slam face-first onto the TV glass at the left / bottom-left edge (strictly
 * outside the centred QR card), with a comic starburst and dizzy stars, then squeak-slide down and drop away.
 */
function ScreenSplats({ splats }: { splats: readonly ScreenSplat[] }) {
  if (splats.length === 0) return null;
  return (
    <div className="rr-tv-splats" aria-hidden data-testid="tv-splats" data-count={splats.length}>
      {splats.map((s, i) => (
        <div key={s.key} className={`rr-tv-splat is-${i}`} data-member={s.memberId}>
          <span className="rr-tv-splat-burst" />
          <div className="rr-tv-splat-face">
            <StickerAvatar
              name={s.name}
              imageUrl={s.avatar.selfieUrl}
              color={s.avatar.bodyColor}
              hat={s.avatar.hat}
              size={132}
              style={{ "--_size": "var(--rr-splat-face)" } as CSSProperties}
            />
          </div>
          <b className="rr-tv-splat-word">SPLAT!</b>
          <span className="rr-tv-splat-dizzy">
            <i>★</i>
            <i>✦</i>
            <i>★</i>
          </span>
        </div>
      ))}
    </div>
  );
}

export function tvChrome({ qrSnapped, morph, inAct }: { qrSnapped: boolean; morph: QrMorphState; inAct: boolean }) {
  return { lobbyHud: !qrSnapped && !inAct, actAside: inAct && (qrSnapped || morph !== "chaos") };
}

export default function TvLobby() {
  const scene = useRef<LobbySceneHandle | null>(null);
  const [webgl] = useState(() => typeof document !== "undefined" && hasWebGL());
  const [sceneKey, setSceneKey] = useState(0);
  const [sceneStatus, setSceneStatus] = useState<"loading" | "ready" | "waiting" | "remounting" | "failed">("loading");
  const sceneFailed = sceneStatus === "failed" || sceneStatus === "waiting";
  const recovering = sceneStatus === "waiting" || sceneStatus === "remounting";
  const sceneReady = sceneStatus === "ready";
  const [recovery] = useState(() => new SceneRecovery({
    supported: hasWebGL,
    fallback: retry => setSceneStatus(retry ? "waiting" : "failed"),
    remount: () => {
      setSceneStatus("remounting");
      setSceneKey(key => key + 1);
    },
  }));
  useEffect(() => () => recovery.dispose(), [recovery]);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [lastSfx, setLastSfx] = useState<SoundboardClipId | "">("");
  const [yeets, setYeets] = useState(0);
  const [morph, setMorph] = useState<QrMorphState>("chaos");
  const [hats, setHats] = useState<Map<string, ToyHatId>>(() => new Map());
  const [riders, setRiders] = useState<Map<string, number>>(() => new Map());
  const [reactions, setReactions] = useState<TvReactionBurst[]>([]);
  const [splats, setSplats] = useState<ScreenSplat[]>([]);
  const [splatGag] = useState(() => new SplatGag(setSplats));
  useEffect(() => () => splatGag.dispose(), [splatGag]);
  const [tomatoCount, setTomatoCount] = useState(0);
  const [tomatoes, setTomatoes] = useState<TomatoGlassSplat[]>([]);
  const [glass] = useState(() => new TomatoGlass(setTomatoes));
  useEffect(() => () => glass.dispose(), [glass]);
  const splatSeq = useRef(0);
  const feedId = useRef(0);
  const reactionId = useRef(0);
  const roomRef = useRef<LobbySnapshot | null>(null);
  const [tvMute] = useState(() => new TvMuteGate());
  const online = useRef<Set<string> | null>(null);
  const { unlocked } = useArcadeSfx();

  const say = useCallback((text: string) => setFeed((f) => pushFeed(f, { id: ++feedId.current, text })), []);
  const playSfx = useCallback((name: ArcadeSfxName, detune = 0) => playTvSfx(name, tvMute, undefined, { detune }), [tvMute]);
  const [yeetRouter] = useState(
    () =>
      new YeetRouter({
        sceneYeet: () => {
          const s = scene.current;
          return s ? (onLaunch) => s.yeet(onLaunch) : null;
        },
        onLaunch: (n, ids) => {
          setYeets((y) => y + 1);
          splatGag.show(splatsFor(ids, roomRef.current?.players ?? [], ++splatSeq.current));
          setFeed((f) => pushFeed(f, { id: ++feedId.current, text: `💥 YEET! ${n} player${n === 1 ? "" : "s"} launched!` }));
        },
        whoosh: () => playTvSfx("whoosh", tvMute),
      }),
  );
  useEffect(() => () => yeetRouter.dispose(), [yeetRouter]);

  const onMessage = useCallback(
    (msg: RoomServerMessage) => {
      const s = scene.current;
      switch (msg.type) {
        case "snapshot": {
          roomRef.current = msg.room;
          glass.snap(msg.room.qrSnapped);
          tvMute.observe(msg.room.tvMuted);
          // Snapshots carry every hat swap so far: local overrides are no longer needed.
          setHats((h) => (h.size ? new Map() : h));
          const now = new Set(msg.room.players.filter((p) => p.connected).map((p) => p.memberId));
          if (online.current) {
            for (const p of msg.room.players) if (now.has(p.memberId) && !online.current.has(p.memberId)) say(`👋 ${p.name} dropped in!`);
          }
          online.current = now;
          return;
        }
        case "show-state":
          if (roomRef.current) roomRef.current = { ...roomRef.current, showState: msg.show };
          return;
        case "player-move":
          s?.move(msg.memberId, msg.x, msg.y);
          return;
        case "player-jump":
          s?.jump(msg.memberId);
          return;
        case "player-hat":
          setHats((h) => new Map(h).set(msg.memberId, msg.hat));
          return;
        case "player-emote": {
          if (msg.kind === "tomato") {
            setTomatoCount(n => n + 1);
            say(`🍅 ${msg.name} threw a tomato!`);
            if (!s) playSfx("whoosh");
            const heckle = shouldHeckleGlass(roomRef.current?.showState) &&
              glass.lob(msg.name, !s || window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => {
                scene.current?.glassImpact();
                playSfx("pop");
                playTvSfx("boing", tvMute, undefined, { detune: 320 });
              });
            s?.emote(msg.memberId, msg.kind, heckle);
            if (!s && !heckle) playSfx("pop");
            return;
          }
          s?.emote(msg.memberId, msg.kind);
          if (!s) playSfx(msg.kind === "mega-rip" ? "rip" : msg.kind === "confetti" ? "pop" : msg.kind);
          const text: Record<typeof msg.kind, string> = {
            honk: `📢 ${msg.name} honked!`,
            confetti: `🎉 ${msg.name} popped confetti!`,
            toot: `💨 ${msg.name} tooted — knockback!`,
            "mega-rip": `💥 ${msg.name} unleashed a MEGA RIP!`,
          };
          say(text[msg.kind]);
          return;
        }
        case "qr-snapped":
          // Announced when the wind-up actually launches (330 ms on), with or without the 3D scene:
          // a snap released before then yeets nobody.
          glass.snap(msg.snapped);
          splatGag.qrSnapped(msg.snapped);
          yeetRouter.qrSnapped(msg.snapped, msg.yeet);
          if (!msg.snapped) {
            say("🌍 The QR slab floats back into orbit");
          }
          return;
        case "unstick-all":
          s?.unstickAll();
          say("🌀 Everyone parachutes back to the couch!");
          return;
        case "sfx":
          setLastSfx(msg.clip);
          playSfx(clipSfx(msg.clip));
          return;
        case "show-reaction": {
          const at = Date.now();
          const burst: TvReactionBurst = { id: ++reactionId.current, memberId: msg.memberId, name: msg.name, reaction: msg.reaction, at };
          setReactions((r) => [...r.filter((b) => at - b.at < REACTION_TTL_MS), burst].slice(-MAX_REACTIONS));
          say(`${msg.name} ${REACTION_TEXT[msg.reaction]}`);
          return;
        }
        default:
          return;
      }
    },
    [playSfx, say, yeetRouter, splatGag, tvMute, glass],
  );

  const { status, snapshot: room, error, show } = useRoomChannel({
    onOpen: (send) => send({ type: "hello", role: "tv" }),
    onMessage,
  });
  if (room && !roomRef.current) {
    roomRef.current = room;
    tvMute.observe(room.tvMuted);
  }

  // D-25: the show music follows the phase (TV only), lifts in the last 10s of a running round, and stops
  // when the TV unmounts.
  const { setMood: setMusicMood, setUrgency: setMusicUrgency } = useMusic();
  const musicMood = tvMusicMood(show, room?.tvMuted ?? false);
  const musicUrgent = useTimerUrgent(show?.roundTimer);
  useEffect(() => setMusicMood(musicMood), [musicMood, setMusicMood]);
  useEffect(() => setMusicUrgency(musicUrgent), [musicUrgent, setMusicUrgency]);
  // DER-76: the Family Feud board's buzz-in, tile flips and strikes, behind the GM's TV mute like every TV sound.
  // DER-77: Personal Jeopardy reuses them: a rep's buzz, Correct (the flip) and Wrong (the strike).
  const feudPrev = useRef<FeudCue | null>(null);
  const jeopardyPrev = useRef<JeopardyCue | null>(null);
  // DER-111/DER-124: each Goal Bingo row that stamps crushed goals goes off with a recorded explosion (plus the
  // airhorn on a new bingo line); a row with nothing crushed gets the quiet, pitched-down thud.
  const bingoPrev = useRef<BingoSpotlight | null>(null);
  useEffect(() => {
    const next = show?.phase === "act3_hot_seat" ? feudCue(show) : null;
    for (const name of feudSfx(feudPrev.current, next)) playSfx(name);
    feudPrev.current = next;
    const jNext = show?.phase === "act3_hot_seat" ? jeopardyCue(show) : null;
    for (const name of jeopardySfx(jeopardyPrev.current, jNext)) playSfx(name);
    jeopardyPrev.current = jNext;
    const bNext = show?.phase === "act5_wrapped_bingo" && show.step === "bingo_spotlight" ? show.bingoSpotlight : null;
    for (const { name, opts } of rowHitSfx(rowHit(bingoPrev.current, bNext))) playTvSfx(name, tvMute, undefined, opts);
    bingoPrev.current = bNext;
  }, [show, playSfx, tvMute]);
  useEffect(
    () => () => {
      setMusicMood(null);
      setMusicUrgency(false);
    },
    [setMusicMood, setMusicUrgency],
  );

  // Keep `players` referentially stable unless something the scene cares about changed.
  const players = useMemo(() => spawnable(room, hats), [room, hats]);
  const roomPlayers = room?.players;
  const membersById = useMemo<Record<string, LobbyMember>>(() => Object.fromEntries((roomPlayers ?? []).map((p) => [p.memberId, p])), [roomPlayers]);

  const onRiders = useCallback((ids: string[]) => setRiders((prev) => updateRiders(prev, ids, Date.now())), []);
  const onReady = useCallback(() => setSceneStatus("ready"), []);
  const onMorph = useCallback((m: QrMorphState) => setMorph(m), []);

  useEffect(() => {
    document.title = "Rewind Rumble — TV";
  }, []);

  // Bursts age out on their own even when no new reaction arrives.
  useEffect(() => {
    const oldest = reactions[0];
    if (!oldest) return;
    const t = setTimeout(() => setReactions((r) => r.filter((b) => Date.now() - b.at < REACTION_TTL_MS)), Math.max(50, oldest.at + REACTION_TTL_MS - Date.now()));
    return () => clearTimeout(t);
  }, [reactions]);

  const actShow = isActShow(show) ? show : null;
  const photos = useScrapbook(status === "live" && !actShow);
  // Act 2: the clip player reports when it really pauses on the freeze frame (and when it rolls again).
  const [clip, setClip] = useState<ClipSignal | null>(null);
  useEffect(() => {
    const on = (e: Event) => setClip((e as CustomEvent<ClipSignal>).detail);
    window.addEventListener(CLIP_SIGNAL_EVENT, on);
    return () => window.removeEventListener(CLIP_SIGNAL_EVENT, on);
  }, []);
  const stageCue = useMemo(() => stageCueFor(show, clip), [show, clip]);
  // Finale family photo: the shutter pad holds a flash + polaroid frame for a beat.
  const [photo, setPhoto] = useState(NO_PHOTO);
  const [photoFrame] = useState(() => new PhotoFrame(setPhoto));
  useEffect(() => () => photoFrame.dispose(), [photoFrame]);
  const onPhoto = photoFrame.press;
  const monarchId = longestRider(riders);
  const monarch = monarchId ? room?.players.find((p) => p.memberId === monarchId)?.name ?? null : null;
  const connected = room?.players.filter((p) => p.connected) ?? [];
  const guests = room?.players.filter((p) => p.isGuest) ?? [];
  const seats = (room?.rosterChoices.length ?? 0) + guests.length;
  const dock = dockSeats([
    ...(room?.rosterChoices ?? []).map((c) => ({ memberId: c.memberId, name: c.name, avatar: c.avatar, connected: c.connected, guest: false })),
    ...guests.map((g) => ({ memberId: g.memberId, name: g.name, avatar: g.avatar, connected: g.connected, guest: true })),
  ]);
  const phase = room?.phase ?? "lobby";
  const qrSnapped = room?.qrSnapped ?? false;
  // A release seen only through the room state (reconnect, missed message) clears the glass just the same.
  useEffect(() => {
    if (!qrSnapped) splatGag.qrSnapped(false);
  }, [qrSnapped, splatGag]);
  const show3D = webgl && !sceneFailed;
  // A failed scene can no longer report the end of a QR release animation.
  const { lobbyHud, actAside } = tvChrome({ qrSnapped, morph: show3D && !recovering ? morph : "chaos", inAct: !!actShow });
  const mode = tvFallbackMode({ inAct: !!actShow, qrSnapped, recovering });

  const flat2D = mode === "backdrop" ? (
    <div className="rr-tv-fallback is-act" data-testid="tv-fallback-stage" aria-hidden />
  ) : room ? (
    <div className="rr-tv-fallback">
      <MiniQr text={room.joinUrl} size={320} label={`Scan to join: ${room.joinUrl}`} testId="tv-fallback-qr" />
      <p className="rr-tv-fallback-hint rr-tv-card">The 3D lobby needs WebGL — scan the code to join anyway!</p>
    </div>
  ) : null;

  const soundBar = room ? (
    <TvSoundBar creditMood={tvCreditMood(show)} tvMuted={room.tvMuted} sfxUnlocked={unlocked} credit={lobbyHud || show?.phase === "finale_awards"} fullCredits={lobbyHud} />
  ) : null;

  // The chaos feed: top-right beside the JOIN pill in the lobby, under the act header during the show.
  const feedAside = (
    <aside className={actShow ? "rr-tv-hud-feed" : "rr-tv-hud-tr"}>
      {room && !actShow && (
        <div className="rr-tv-join rr-tv-card" data-testid="tv-join-url">
          <span>JOIN</span> <strong>{room.joinUrl}</strong>
        </div>
      )}
      <ol className="rr-tv-feed" aria-label="Chaos feed">
        {feed.map((f) => (
          <li key={f.id} className="rr-tv-toast" role="status">
            {f.text}
          </li>
        ))}
      </ol>
    </aside>
  );

  return (
    <div
      className={`rr-tv${actShow ? " is-act" : ""}`}
      data-rr-theme="stage"
      data-testid="tv-lobby"
      data-tomato-count={tomatoCount}
      data-qr-snapped={String(qrSnapped)}
      data-qr-morph={morph}
      data-act-aside={String(actAside)}
      data-phase={phase}
      data-show-phase={show?.phase ?? "lobby"}
      data-show-step={show?.step ?? "idle"}
      data-stage-set={stageCue.set}
      data-live-picks={livePickCount(show)}
      data-photo-count={photo.seq}
      data-photo-open={String(photo.open)}
      data-paused={String(room?.paused ?? false)}
      data-connected-count={connected.length}
      data-last-sfx={lastSfx}
      data-yeet-count={yeets}
      data-webgl={show3D ? "ok" : "fallback"}
      data-scene={show3D ? (sceneReady ? "ready" : "loading") : "2d"}
      data-socket={status}
    >
      {!qrSnapped && <TomatoScreenSplats items={tomatoes} />}
      {photo.open && (
        <div className="rr-tv-photo" key={photo.seq} data-testid="tv-photo" aria-hidden>
          <span className="rr-tv-photo-cap">📸 2026 Family Photo!</span>
        </div>
      )}
      <div className="rr-tv-canvas">
        {room && show3D && (
          <SceneBoundary key={sceneKey} onFail={recovery.sceneError}>
            <Suspense fallback={null}>
              <LobbyScene
                players={players}
                expectedPlayers={expectedPlayers(room)}
                joinUrl={room.joinUrl}
                year={room.year}
                qrSnapped={qrSnapped}
                qrTucked={!!actShow && !qrSnapped}
                handleRef={scene}
                onRiders={onRiders}
                onMorph={onMorph}
                onReady={onReady}
                onContextLost={recovery.contextLost}
                onContextRestored={recovery.contextRestored}
                onSfx={playSfx}
                cue={stageCue}
                onPhoto={onPhoto}
              />
            </Suspense>
          </SceneBoundary>
        )}
        {room && (!show3D || recovering) && flat2D}
      </div>

      {/* Like the dock and mini-QR, the title card steps aside while the QR is snapped flat (clear quiet zone). */}
      {lobbyHud && (
        <div className="rr-tv-hud-tl-col">
          <header className="rr-tv-hud-tl rr-tv-card">
            <h1 className="rr-tv-title">
              REWIND RUMBLE <b>{shortYear(room?.year ?? 2026)}</b>
            </h1>
            <div className="rr-tv-count" data-testid="tv-count">
              <PeopleIcon /> {connected.length} / {seats} <small>IN LOBBY</small>
            </div>
            {/* Test-readable (#117): the rider set this crown was picked from, in the same render as the name. */}
            <div className="rr-tv-monarch" data-testid="tv-monarch" data-monarch={monarchId ?? ""} data-slab-riders={[...riders.keys()].join(" ")}>
              👑 QR Moon Monarch
              {monarch ? (
                <>
                  : <strong>{monarch}</strong>
                </>
              ) : (
                " — jump on the QR!"
              )}
            </div>
          </header>
          {!actShow && <LobbyLore />}
          {!actShow && photos.length > 0 && <LobbyScrapbook photos={photos} />}
        </div>
      )}

      {/* Kept mounted (act stages hold local state) but hidden while the QR is snapped flat, reloads included. */}
      {actShow && room && (
        <>
          {/* One top-left column: the chaos toasts always stack below the header, however tall the timer makes it. */}
          <div className="rr-tv-act-tl" data-testid="tv-act-topleft">
            <header className="rr-tv-act-header rr-tv-card" data-testid="tv-act-header">
              <h1>{actTitle(actShow)}</h1>
              <span className="rr-tv-act-step">{stepLabel(actShow)}</span>
              {actShow.roundTimer && <RoundTimerPill timer={actShow.roundTimer} variant="tv" />}
            </header>
            {feedAside}
          </div>
          <div className="rr-tv-act-zone" data-testid="tv-act-stage" data-show-phase={actShow.phase} data-show-step={actShow.step}>
            {tvStageFor(actShow, { snapshot: room, membersById, reactions }) ?? <ActReady title={actTitle(actShow)} />}
          </div>
          {/* One bottom-left column: the (wrapping) scoreboard, then the sound bar, so neither covers the other. */}
          <div className="rr-tv-act-bl" data-testid="tv-act-bottomleft">
            <Scoreboard show={actShow} room={room} />
            {soundBar}
          </div>
        </>
      )}

      {!(actShow && room) && feedAside}

      {/* The dock steps aside while the QR is snapped flat so nothing covers its quiet zone. */}
      {room && lobbyHud && (
        <nav className={`rr-tv-dock${dock.extra > 0 ? " is-compact" : ""}`} aria-label="Who's here" data-testid="tv-dock" data-dock-shown={dock.shown.length} data-dock-extra={dock.extra}>
          {/* Chips live in their own box so a long name can only shrink a chip, never push `+N more` out of view. */}
          <div className="rr-tv-dock-chips" data-testid="tv-dock-chips">
            {dock.shown.map((s) => (
              <div key={s.memberId} className={`rr-tv-seat${s.guest ? " is-guest" : ""} ${s.connected ? "is-online" : "is-waiting"}`} data-member={s.memberId} data-online={String(s.connected)}>
                <StickerAvatar name={s.name} imageUrl={s.guest ? undefined : s.avatar.selfieUrl} color={s.avatar.bodyColor} hat={s.avatar.hat} size={dock.extra > 0 ? 32 : 44} />
                <span className="rr-tv-seat-name" title={s.name}>
                  <span className="rr-tv-dot" aria-hidden /> {s.name}
                  {s.guest && <em> (guest)</em>}
                </span>
              </div>
            ))}
          </div>
          {dock.extra > 0 && (
            <div className="rr-tv-dock-more" data-testid="tv-dock-more">
              +{dock.extra} more
            </div>
          )}
          {room.rosterChoices.length === 0 && guests.length === 0 && <p className="rr-tv-empty rr-tv-card">No family on the roster yet — add people in GM Studio.</p>}
        </nav>
      )}

      {room && lobbyHud && (
        <div className="rr-tv-miniqr rr-tv-card">
          <span>Scan to</span>
          <MiniQr text={room.joinUrl} size={124} label={`Scan to join: ${room.joinUrl}`} testId="tv-mini-qr" />
          <span>join</span>
        </div>
      )}

      {!(actShow && room) && soundBar}

      <ScreenSplats splats={splats} />

      {room?.paused && (
        <div className="rr-tv-paused" role="status">
          ⏸ Paused by the Game Master
        </div>
      )}

      {!room && (
        <div className="rr-tv-stage">
          <div className="rr-tv-stage-card">
            <h2>{error ?? "Warming up the lobby…"}</h2>
          </div>
        </div>
      )}
    </div>
  );
}
