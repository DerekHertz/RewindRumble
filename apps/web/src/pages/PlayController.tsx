/**
 * `/play` — grandparent-first phone controller. Screen A: tap your face, then one giant DROP IN button
 * (or join as a guest; no passwords). Screen B: move ring (drag or tap arrows to hop), JUMP, hat swap
 * and the HONK / POP / TOOT! chaos bar (hold TOOT! for a MEGA RIP). Talks to `/ws/room` as a player.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { LobbyEmoteKind, LobbyRosterChoice, RoomServerMessage, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, haptic, StickerAvatar, TOY_COLORS } from "@rewind-rumble/design-system";
import {
  ARROW_HOP_MS,
  ARROW_VECTORS,
  cooldownLabel,
  cooldownRemaining,
  emoteForPress,
  HAT_CYCLE,
  HAT_LABELS,
  LONG_PRESS_MS,
  MoveThrottle,
  nextHat,
  ringVector,
  type ArrowDir,
} from "../lib/lobbyMath";
import { useRoomChannel } from "../lib/roomSocket";

interface Seat {
  memberId: string;
  name: string;
  isGuest: boolean;
}

interface GuestDraft {
  name: string;
  color: ToyColorId;
  hat: ToyHatId;
}

const SEAT_KEY = "rr-play-seat";
const COLOR_IDS = Object.keys(TOY_COLORS) as ToyColorId[];
const RING = 220;

function rememberedSeat(): string | null {
  try {
    return window.localStorage.getItem(SEAT_KEY);
  } catch {
    return null;
  }
}

function remember(memberId: string | null) {
  try {
    if (memberId) window.localStorage.setItem(SEAT_KEY, memberId);
    else window.localStorage.removeItem(SEAT_KEY);
  } catch {
    /* private mode */
  }
}

export default function PlayController() {
  const [seat, setSeat] = useState<Seat | null>(null);
  const [picked, setPicked] = useState<string | null>(() => (typeof window === "undefined" ? null : rememberedSeat()));
  const [joining, setJoining] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hat, setHat] = useState<ToyHatId>("none");
  const [cooldowns, setCooldowns] = useState<Partial<Record<LobbyEmoteKind, number>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [guestOpen, setGuestOpen] = useState(false);
  const [guest, setGuest] = useState<GuestDraft>({ name: "", color: "sky", hat: "party" });
  const seatRef = useRef<Seat | null>(null);
  const guestRef = useRef<GuestDraft | null>(null);
  seatRef.current = seat;

  const flash = useCallback((text: string) => setNotice(text), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  const startCooldown = useCallback((kind: LobbyEmoteKind, ms: number) => {
    setCooldowns((c) => ({ ...c, [kind]: Date.now() + ms }));
    setNow(Date.now());
  }, []);

  const onMessage = useCallback(
    (msg: RoomServerMessage) => {
      switch (msg.type) {
        case "seat-assigned": {
          const s = { memberId: msg.memberId, name: msg.name, isGuest: msg.isGuest };
          setSeat(s);
          setJoining(false);
          setBanner(null);
          if (!msg.isGuest) remember(msg.memberId);
          return;
        }
        case "snapshot": {
          const me = seatRef.current && msg.room.players.find((p) => p.memberId === seatRef.current!.memberId);
          if (me) setHat(me.avatar.hat);
          return;
        }
        case "player-hat":
          if (msg.memberId === seatRef.current?.memberId) setHat(msg.hat);
          return;
        case "player-emote":
          if (msg.memberId === seatRef.current?.memberId) startCooldown(msg.kind, msg.cooldownMs);
          return;
        case "cooldown-rejected":
          startCooldown(msg.kind, msg.remainingMs);
          flash(`⏳ ${msg.kind === "mega-rip" ? "Mega rip" : msg.kind === "toot" ? "Toot" : "That"} is recharging — ${cooldownLabel(msg.remainingMs)}`);
          return;
        case "kicked": {
          const who = seatRef.current?.name ?? "your seat";
          setBanner(msg.reason === "reclaimed" ? `📱 ${who} was just picked on another phone. Tap your face to jump back in!` : `🚪 ${msg.reason}. Tap your face to rejoin.`);
          setSeat(null);
          guestRef.current = null;
          setJoining(false);
          return;
        }
        case "error":
          setJoining(false);
          flash(`😬 ${msg.message}`);
          return;
        default:
          return;
      }
    },
    [flash, startCooldown],
  );

  const { status, snapshot: room, error, send } = useRoomChannel({
    onOpen: (sendRaw) => {
      sendRaw({ type: "hello", role: "player" });
      // Dropped connection (Wi-Fi blip): take the same seat back.
      const s = seatRef.current;
      if (s && !s.isGuest) sendRaw({ type: "join-seat", memberId: s.memberId });
      else if (s?.isGuest && guestRef.current) {
        const g = guestRef.current;
        sendRaw({ type: "join-guest", name: g.name.trim(), bodyColor: g.color, hat: g.hat });
      }
    },
    onMessage,
  });

  // Tick the countdown labels while anything is cooling down.
  const cooling = Object.values(cooldowns).some((u) => u && u > now);
  useEffect(() => {
    if (!cooling) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [cooling]);

  useEffect(() => {
    document.title = "Rewind Rumble — Play";
  }, []);

  const choices = room?.rosterChoices ?? [];
  const pickedChoice = choices.find((c) => c.memberId === picked) ?? null;

  const dropIn = (c: LobbyRosterChoice) => {
    haptic(20);
    setJoining(true);
    guestRef.current = null;
    if (!send({ type: "join-seat", memberId: c.memberId })) {
      setJoining(false);
      flash("📡 Reconnecting… try again in a second");
    }
  };

  const joinGuest = () => {
    const name = guest.name.trim();
    if (name.length < 1 || Array.from(name).length > 24) {
      flash("✏️ Names are 1–24 characters");
      return;
    }
    haptic(20);
    setJoining(true);
    guestRef.current = { ...guest, name };
    if (!send({ type: "join-guest", name, bodyColor: guest.color, hat: guest.hat })) {
      setJoining(false);
      flash("📡 Reconnecting… try again in a second");
    }
  };

  const leave = () => {
    send({ type: "leave-seat" });
    setSeat(null);
    guestRef.current = null;
  };

  if (!seat) {
    return (
      <main className="rr-play" data-testid="play-picker" data-socket={status}>
        <h1 className="rr-play-title">Tap Your Face to Join!</h1>
        {banner && (
          <div className="rr-play-banner" role="alert" data-testid="play-kicked">
            {banner}
          </div>
        )}
        {error && !room && <p className="rr-play-muted">{error}</p>}
        {!room && !error && <p className="rr-play-muted">Finding the party…</p>}
        <div className="rr-face-grid" role="radiogroup" aria-label="Who are you?">
          {choices.map((c) => (
            <button
              key={c.memberId}
              type="button"
              role="radio"
              aria-checked={picked === c.memberId}
              className={`rr-face-choice${picked === c.memberId ? " is-picked" : ""}`}
              onClick={() => {
                haptic(10);
                setPicked(c.memberId);
              }}
            >
              <StickerAvatar name={c.name} imageUrl={c.avatar.selfieUrl} color={c.avatar.bodyColor} hat={c.avatar.hat} size={84} />
              <span className="rr-face-name">{c.name}</span>
              {c.connected && <span className="rr-face-live">In lobby · reclaim</span>}
            </button>
          ))}
        </div>
        {room && choices.length === 0 && <p className="rr-play-muted">Nobody is on the family roster yet — join as a guest below!</p>}

        {pickedChoice && (
          <ArcadeButton variant="coral" size="xl" fullWidth className="rr-drop-in" loading={joining} onClick={() => dropIn(pickedChoice)}>
            🚀 DROP IN AS {pickedChoice.name.toUpperCase()}!
          </ArcadeButton>
        )}

        {!guestOpen ? (
          <button type="button" className="rr-guest-link" onClick={() => setGuestOpen(true)}>
            + Join as Guest
          </button>
        ) : (
          <section className="rr-guest-form" aria-label="Join as a guest">
            <ArcadeInput
              label="Your name"
              value={guest.name}
              maxLength={24}
              placeholder="e.g. Cousin Pat"
              onChange={(e) => setGuest((g) => ({ ...g, name: e.target.value }))}
            />
            <div className="rr-swatches" role="radiogroup" aria-label="Toy color">
              {COLOR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={guest.color === id}
                  aria-label={TOY_COLORS[id].label}
                  className={`rr-swatch${guest.color === id ? " is-picked" : ""}`}
                  style={{ background: TOY_COLORS[id].hex, borderColor: TOY_COLORS[id].shadow }}
                  onClick={() => setGuest((g) => ({ ...g, color: id }))}
                />
              ))}
            </div>
            <div className="rr-swatches" role="radiogroup" aria-label="Hat">
              {HAT_CYCLE.map((h) => (
                <button
                  key={h}
                  type="button"
                  role="radio"
                  aria-checked={guest.hat === h}
                  className={`rr-hat-chip${guest.hat === h ? " is-picked" : ""}`}
                  onClick={() => setGuest((g) => ({ ...g, hat: h }))}
                >
                  {HAT_LABELS[h]}
                </button>
              ))}
            </div>
            <ArcadeButton variant="sky" size="lg" fullWidth loading={joining} onClick={joinGuest}>
              🎉 Join as Guest
            </ArcadeButton>
          </section>
        )}
        {notice && (
          <div className="rr-play-notice" role="status">
            {notice}
          </div>
        )}
      </main>
    );
  }

  const me = room?.players.find((p) => p.memberId === seat.memberId);
  const tootLeft = cooldownRemaining(cooldowns.toot ?? 0, now);
  const megaLeft = cooldownRemaining(cooldowns["mega-rip"] ?? 0, now);

  const emote = (kind: LobbyEmoteKind) => {
    const left = cooldownRemaining(cooldowns[kind] ?? 0, Date.now());
    if (left > 0) {
      flash(`⏳ ${kind === "mega-rip" ? "Mega rip" : kind === "toot" ? "Toot" : "Easy there"} recharging — ${cooldownLabel(left)}`);
      haptic([10, 40, 10]);
      return;
    }
    haptic(kind === "mega-rip" ? [30, 30, 60] : 20);
    send({ type: "emote", kind });
  };

  return (
    <main className="rr-play rr-play-live" data-testid="play-controller" data-socket={status} data-member={seat.memberId}>
      <header className="rr-play-top">
        <StickerAvatar name={seat.name} imageUrl={me?.avatar.selfieUrl} color={me?.avatar.bodyColor ?? "sky"} hat={hat} size={52} />
        <div className="rr-play-who">
          <strong data-testid="play-name">{seat.name}</strong>
          <span className="rr-play-hat" data-testid="play-hat">
            {HAT_LABELS[hat]}
          </span>
        </div>
        <span className={`rr-live-badge${status === "live" ? "" : " is-off"}`}>{status === "live" ? "● Live" : "○ Reconnecting"}</span>
        <button type="button" className="rr-switch" onClick={leave}>
          Switch
        </button>
      </header>

      <MoveRing send={send} />

      <div className="rr-play-actions">
        <ArcadeButton
          variant="sunbeam"
          size="xl"
          className="rr-jump"
          onClick={() => {
            haptic(15);
            send({ type: "jump" });
          }}
        >
          🦘 JUMP!
        </ArcadeButton>
        <ArcadeButton
          variant="neutral"
          size="lg"
          className="rr-hat-swap"
          onClick={() => {
            const h = nextHat(hat);
            setHat(h);
            send({ type: "swap-hat", hat: h });
          }}
        >
          🎩 Swap Hat
        </ArcadeButton>
      </div>

      <div className="rr-chaos-bar">
        <ArcadeButton variant="sky" size="lg" className="rr-chaos" onClick={() => emote("honk")}>
          📢 HONK
        </ArcadeButton>
        <ArcadeButton variant="lavender" size="lg" className="rr-chaos" onClick={() => emote("confetti")}>
          🎉 POP
        </ArcadeButton>
        <TootButton tootLeft={tootLeft} megaLeft={megaLeft} onFire={emote} />
      </div>

      {notice && (
        <div className="rr-play-notice" role="status" data-testid="play-notice">
          {notice}
        </div>
      )}
    </main>
  );
}

/** 💨 TOOT! — tap to toot, press and hold ≥450 ms for a MEGA RIP. Shows the live cooldown. */
function TootButton({ tootLeft, megaLeft, onFire }: { tootLeft: number; megaLeft: number; onFire: (kind: LobbyEmoteKind) => void }) {
  const pressedAt = useRef<number | null>(null);
  const [charged, setCharged] = useState(false);
  const chargeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const release = () => {
    if (chargeTimer.current) clearTimeout(chargeTimer.current);
    chargeTimer.current = null;
    setCharged(false);
  };
  return (
    <ArcadeButton
      variant="mint"
      size="lg"
      className={`rr-chaos rr-toot${charged ? " is-charged" : ""}`}
      data-testid="play-toot"
      aria-label={tootLeft > 0 ? `Toot recharging ${cooldownLabel(tootLeft)}` : "Toot! Hold for a mega rip"}
      onPointerDown={() => {
        pressedAt.current = performance.now();
        chargeTimer.current = setTimeout(() => setCharged(true), LONG_PRESS_MS);
      }}
      onPointerLeave={release}
      onPointerCancel={release}
      onClick={() => {
        const held = pressedAt.current === null ? 0 : performance.now() - pressedAt.current;
        pressedAt.current = null;
        release();
        onFire(emoteForPress(held));
      }}
    >
      {charged ? "💥 MEGA!" : tootLeft > 0 ? `💨 ${cooldownLabel(tootLeft)}` : "💨 TOOT!"}
      {megaLeft > 0 && !charged && <span className="rr-toot-mega">mega {cooldownLabel(megaLeft)}</span>}
    </ArcadeButton>
  );
}

/** Drag anywhere in the ring to steer smoothly, or tap an arrow to hop that way. */
function MoveRing({ send }: { send: (msg: { type: "move"; x: number; y: number } | { type: "jump" }) => boolean }) {
  const ring = useRef<HTMLDivElement>(null);
  const throttle = useRef(new MoveThrottle());
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const dragging = useRef(false);
  const hopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const push = (v: { x: number; y: number } | null) => {
    if (v) send({ type: "move", x: v.x, y: v.y });
  };

  const track = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ring.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const v = ringVector(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2), r.width / 2 - 24);
    setKnob(v);
    push(throttle.current.offer(v, performance.now()));
  };

  const end = () => {
    dragging.current = false;
    setKnob({ x: 0, y: 0 });
    push(throttle.current.release(performance.now()));
  };

  useEffect(() => () => void (hopTimer.current && clearTimeout(hopTimer.current)), []);

  const hop = (dir: ArrowDir) => {
    const v = ARROW_VECTORS[dir];
    haptic(10);
    send({ type: "move", x: v.x, y: v.y });
    send({ type: "jump" });
    setKnob(v);
    if (hopTimer.current) clearTimeout(hopTimer.current);
    hopTimer.current = setTimeout(() => {
      send({ type: "move", x: 0, y: 0 });
      throttle.current = new MoveThrottle();
      setKnob({ x: 0, y: 0 });
    }, ARROW_HOP_MS);
  };

  const arrows: { dir: ArrowDir; label: string; turn: number }[] = [
    { dir: "N", label: "Hop up", turn: 0 },
    { dir: "W", label: "Hop left", turn: 270 },
    { dir: "E", label: "Hop right", turn: 90 },
    { dir: "S", label: "Hop down", turn: 180 },
  ];

  return (
    <section className="rr-ring-wrap" aria-label="Move">
      <div
        ref={ring}
        className="rr-ring"
        style={{ width: RING, height: RING }}
        data-testid="play-move-ring"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          track(e);
        }}
        onPointerMove={(e) => dragging.current && track(e)}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <div className="rr-ring-knob" style={{ transform: `translate(${knob.x * (RING / 2 - 40)}px, ${-knob.y * (RING / 2 - 40)}px)` }} aria-hidden />
        {arrows.map((a) => (
          <button key={a.dir} type="button" className={`rr-ring-arrow rr-ring-${a.dir}`} aria-label={a.label} onClick={() => hop(a.dir)}>
            {/* SVG, not ▲/▶ characters: some phones render those as colour emoji. */}
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden style={{ transform: `rotate(${a.turn}deg)` }}>
              <path d="M12 4 L21 19 H3 Z" fill="#1F1D36" stroke="#1F1D36" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
      <p className="rr-play-muted">Drag to run · tap an arrow to hop</p>
    </section>
  );
}
