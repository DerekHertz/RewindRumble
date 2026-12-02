/**
 * `/tv` — the living-room TV: the kit3d cel-shaded lobby island with the physical snap-flat QR slab
 * (D-12, D-14, D-17), Rapier paper-standee chibis driven live from `/ws/room`, and a HUD of solid cel cards
 * (title, X / N in lobby, 👑 QR Moon Monarch, join URL, chaos feed, roster dock, corner mini-QR).
 */
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LobbyPlayer, LobbySnapshot, RoomServerMessage, SoundboardClipId, ToyHatId } from "@rewind-rumble/protocol";
import { sfxEngine, StickerAvatar, useArcadeSfx, type ArcadeSfxName } from "@rewind-rumble/design-system";
import { Volume2, VolumeX } from "lucide-react";
import { clipSfx, longestRider, PHASE_LABELS, pushFeed, updateRiders, type FeedEntry, type QrMorphState } from "../lib/lobbyMath";
import { shortYear, useRoomChannel } from "../lib/roomSocket";
import { hasWebGL } from "../lib/toyFace";
import { MiniQr } from "../components/lobby/MiniQr";
import type { LobbySceneHandle } from "../components/lobby/sceneTypes";

const LobbyScene = lazy(() => import("../components/lobby/LobbyScene"));

class SceneBoundary extends Component<{ fallback: ReactNode; onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.warn("3D lobby failed, showing the 2D lobby", err);
    this.props.onFail();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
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

export default function TvLobby() {
  const scene = useRef<LobbySceneHandle | null>(null);
  const [webgl] = useState(() => typeof document !== "undefined" && hasWebGL());
  const [sceneFailed, setSceneFailed] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [lastSfx, setLastSfx] = useState<SoundboardClipId | "">("");
  const [yeets, setYeets] = useState(0);
  const [morph, setMorph] = useState<QrMorphState>("chaos");
  const [hats, setHats] = useState<Map<string, ToyHatId>>(() => new Map());
  const [riders, setRiders] = useState<Map<string, number>>(() => new Map());
  const feedId = useRef(0);
  const roomRef = useRef<LobbySnapshot | null>(null);
  const online = useRef<Set<string> | null>(null);
  const { unlocked } = useArcadeSfx();

  const say = useCallback((text: string) => setFeed((f) => pushFeed(f, { id: ++feedId.current, text })), []);
  const playSfx = useCallback((name: ArcadeSfxName) => {
    if (!roomRef.current?.tvMuted) sfxEngine.play(name);
  }, []);

  const onMessage = useCallback(
    (msg: RoomServerMessage) => {
      const s = scene.current;
      const nameOf = (id: string) => roomRef.current?.players.find((p) => p.memberId === id)?.name ?? "Someone";
      switch (msg.type) {
        case "snapshot": {
          roomRef.current = msg.room;
          // Snapshots carry every hat swap so far: local overrides are no longer needed.
          setHats((h) => (h.size ? new Map() : h));
          const now = new Set(msg.room.players.filter((p) => p.connected).map((p) => p.memberId));
          if (online.current) {
            for (const p of msg.room.players) if (now.has(p.memberId) && !online.current.has(p.memberId)) say(`👋 ${p.name} dropped in!`);
          }
          online.current = now;
          return;
        }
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
          if (msg.yeet) {
            const launched = s?.yeet() ?? 0;
            if (!s) playSfx("whoosh");
            setYeets((n) => n + 1);
            say(`💥 YEET! ${launched} player${launched === 1 ? "" : "s"} launched!`);
          } else if (!msg.snapped) {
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
        default:
          return;
      }
    },
    [playSfx, say],
  );

  const { status, snapshot: room, error } = useRoomChannel({
    onOpen: (send) => send({ type: "hello", role: "tv" }),
    onMessage,
  });
  if (room && !roomRef.current) roomRef.current = room;

  // Keep `players` referentially stable unless something the scene cares about changed.
  const players = useMemo(() => spawnable(room, hats), [room, hats]);

  const onRiders = useCallback((ids: string[]) => setRiders((prev) => updateRiders(prev, ids, Date.now())), []);
  const onReady = useCallback(() => setSceneReady(true), []);
  const onMorph = useCallback((m: QrMorphState) => setMorph(m), []);

  useEffect(() => {
    document.title = "Rewind Rumble — TV";
  }, []);

  const monarchId = longestRider(riders);
  const monarch = monarchId ? room?.players.find((p) => p.memberId === monarchId)?.name ?? null : null;
  const connected = room?.players.filter((p) => p.connected) ?? [];
  const guests = room?.players.filter((p) => p.isGuest) ?? [];
  const seats = (room?.rosterChoices.length ?? 0) + guests.length;
  const phase = room?.phase ?? "lobby";
  const qrSnapped = room?.qrSnapped ?? false;
  const show3D = webgl && !sceneFailed;

  const flat2D = room ? (
    <div className="rr-tv-fallback">
      <MiniQr text={room.joinUrl} size={320} label={`Scan to join: ${room.joinUrl}`} testId="tv-fallback-qr" />
      <p className="rr-tv-fallback-hint rr-tv-card">The 3D lobby needs WebGL — scan the code to join anyway!</p>
    </div>
  ) : null;

  return (
    <div
      className="rr-tv"
      data-rr-theme="stage"
      data-testid="tv-lobby"
      data-qr-snapped={String(qrSnapped)}
      data-qr-morph={morph}
      data-phase={phase}
      data-paused={String(room?.paused ?? false)}
      data-connected-count={connected.length}
      data-last-sfx={lastSfx}
      data-yeet-count={yeets}
      data-webgl={show3D ? "ok" : "fallback"}
      data-scene={show3D ? (sceneReady ? "ready" : "loading") : "2d"}
      data-socket={status}
    >
      <div className="rr-tv-canvas">
        {room && show3D ? (
          <SceneBoundary fallback={flat2D} onFail={() => setSceneFailed(true)}>
            <Suspense fallback={null}>
              <LobbyScene
                players={players}
                joinUrl={room.joinUrl}
                year={room.year}
                qrSnapped={qrSnapped}
                handleRef={scene}
                onRiders={onRiders}
                onMorph={onMorph}
                onReady={onReady}
                onSfx={playSfx}
              />
            </Suspense>
          </SceneBoundary>
        ) : (
          flat2D
        )}
      </div>

      {/* Like the dock and mini-QR, the title card steps aside while the QR is snapped flat (clear quiet zone). */}
      {!qrSnapped && (
        <header className="rr-tv-hud-tl rr-tv-card">
          <h1 className="rr-tv-title">
            REWIND RUMBLE <b>{shortYear(room?.year ?? 2026)}</b>
          </h1>
          <div className="rr-tv-count" data-testid="tv-count">
            <PeopleIcon /> {connected.length} / {seats} <small>IN LOBBY</small>
          </div>
          <div className="rr-tv-monarch" data-testid="tv-monarch">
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
      )}

      <aside className="rr-tv-hud-tr">
        {room && (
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

      {/* The dock steps aside while the QR is snapped flat so nothing covers its quiet zone. */}
      {room && !qrSnapped && (
        <nav className="rr-tv-dock" aria-label="Who's here">
          {room.rosterChoices.map((c) => (
            <div key={c.memberId} className={`rr-tv-seat ${c.connected ? "is-online" : "is-waiting"}`} data-member={c.memberId} data-online={String(c.connected)}>
              <StickerAvatar name={c.name} imageUrl={c.avatar.selfieUrl} color={c.avatar.bodyColor} hat={c.avatar.hat} size={44} />
              <span className="rr-tv-seat-name">
                <span className="rr-tv-dot" aria-hidden /> {c.name}
              </span>
            </div>
          ))}
          {guests.map((g) => (
            <div key={g.memberId} className={`rr-tv-seat is-guest ${g.connected ? "is-online" : "is-waiting"}`} data-member={g.memberId} data-online={String(g.connected)}>
              <StickerAvatar name={g.name} color={g.avatar.bodyColor} hat={g.avatar.hat} size={44} />
              <span className="rr-tv-seat-name">
                <span className="rr-tv-dot" aria-hidden /> {g.name} <em>(guest)</em>
              </span>
            </div>
          ))}
          {room.rosterChoices.length === 0 && guests.length === 0 && <p className="rr-tv-empty rr-tv-card">No family on the roster yet — add people in GM Studio.</p>}
        </nav>
      )}

      {room && !qrSnapped && (
        <div className="rr-tv-miniqr rr-tv-card">
          <span>Scan to</span>
          <MiniQr text={room.joinUrl} size={124} label={`Scan to join: ${room.joinUrl}`} testId="tv-mini-qr" />
          <span>join</span>
        </div>
      )}

      {!unlocked && !room?.tvMuted && (
        <button type="button" className="rr-tv-unlock" data-testid="tv-unlock-sound" onClick={() => sfxEngine.unlock()}>
          <Volume2 size={18} strokeWidth={2.5} aria-hidden /> Click anywhere to unlock TV sound
        </button>
      )}
      {room?.tvMuted && (
        <div className="rr-tv-unlock is-muted">
          <VolumeX size={18} strokeWidth={2.5} aria-hidden /> TV sound muted by the GM
        </div>
      )}

      {room?.paused && (
        <div className="rr-tv-paused" role="status">
          ⏸ Paused by the Game Master
        </div>
      )}

      {phase !== "lobby" && (
        <div className="rr-tv-stage" data-testid="tv-stage-card">
          <div className="rr-tv-stage-card">
            <div className="rr-tv-stage-emoji" aria-hidden>
              🚀
            </div>
            <h2>
              🚀 {PHASE_LABELS[phase]} — Coming in Phase 3
            </h2>
            <p>Phones stay connected. The Game Master can bring everyone back to the lobby any time.</p>
          </div>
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
