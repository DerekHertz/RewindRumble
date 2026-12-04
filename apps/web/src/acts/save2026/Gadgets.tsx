/**
 * D-30 Mission Control gadgets: six chunky cartoon toys, one per kind, worked with touch or mouse (Pointer
 * Events, no device motion) and the keyboard. The gesture math lives in `gestures.ts` (unit-tested); these
 * are thin shells that animate it and send `show-coop-input` through `onSend`. HTML/SVG only (D-17).
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { CoopGadget } from "@rewind-rumble/protocol";
import { useArcadeSfx } from "@rewind-rumble/design-system";
import {
  angleAround,
  clampDial,
  createCrank,
  createHold,
  dialAngle,
  dialFromAngle,
  DIAL_MAX,
  DIAL_MIN,
  leverProgress,
  leverYanked,
  socketAt,
  SQUEEZE_IDLE_MS,
  SQUEEZE_MAX,
} from "./gestures";
import { GADGET_HOW, wireHex, type GadgetOrder } from "./model";
import { useOrderDeadline } from "./useOrderClock";

export interface GadgetProps {
  gadget: CoopGadget;
  /** An order on another phone wants this gadget right now (its owner never sees the text). */
  wanted: boolean;
  /** The live order for this gadget, if any: a new one (or none) starts a crank or squeeze count over. */
  order?: GadgetOrder;
  /**
   * Sends the gadget's value for `orderId`, the live order it was made for (`null`: none was showing). The
   * server completes only that order, so a move for an order that has since ended never scores the next one.
   * `false` when the socket dropped it.
   */
  onSend: (value: boolean | number, orderId: string | null) => boolean | void;
}

/** Lever slot travel in px (the CSS uses the same number). */
export const LEVER_TRAVEL = 120;
const FLASH_MS = 900;
/** How often a shown crank count re-checks whether it has gone idle. */
const CRANK_SETTLE_POLL_MS = 400;
/** Dial − / + taps settle into one send after this long. */
const DIAL_SETTLE_MS = 700;
/**
 * A queued send (a squeeze count, a dial value) that would go out after its order's deadline is sent this long
 * before it instead, and one made inside the margin goes at once: the server judges an order on its own clock,
 * so a value the player set in time must reach it in time (#81).
 */
export const ORDER_DEADLINE_MARGIN_MS = 300;

/** When a send queued until `settleAt` must go: no later than `ORDER_DEADLINE_MARGIN_MS` before `deadline`. */
function sendBy(settleAt: number, deadline: number | null | undefined): number {
  return deadline == null ? settleAt : Math.min(settleAt, deadline - ORDER_DEADLINE_MARGIN_MS);
}

function buzz(ms = 12) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* no haptics: fine */
  }
}

/**
 * A sticker that echoes the move ("SET: 6", "3 TURNS") over the gadget for a moment. It only says what you
 * did, never whether it worked: the phone-wide NAILED IT! / FIZZLED… flash reports that from the server.
 */
function useFlash(): [string | null, (text: string) => void] {
  const [flash, setFlash] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    flash,
    (text: string) => {
      clearTimeout(timer.current);
      setFlash(text);
      timer.current = setTimeout(() => setFlash(null), FLASH_MS);
    },
  ];
}

function GadgetCard({ gadget, wanted, flash, children }: { gadget: CoopGadget; wanted: boolean; flash: string | null; children: ReactNode }) {
  return (
    <article className="s26-gadget" data-kind={gadget.kind} data-wanted={wanted || undefined} data-testid={`save2026-gadget-${gadget.id}`}>
      <header className="s26-gadget-head">
        <h3 className="s26-gadget-label">{gadget.label}</h3>
        <span className="s26-gadget-how">{GADGET_HOW[gadget.kind]}</span>
      </header>
      {wanted ? (
        <p className="s26-wanted" data-testid={`save2026-wanted-${gadget.id}`}>
          SOMEONE NEEDS THIS!
        </p>
      ) : null}
      <div className="s26-gadget-body">{children}</div>
      {flash ? (
        <span key={flash} className="s26-bam" aria-live="polite">
          {flash}
        </span>
      ) : null}
    </article>
  );
}

export function Gadget(props: GadgetProps) {
  switch (props.gadget.kind) {
    case "crank":
      return <Crank {...props} />;
    case "lever":
      return <Lever {...props} />;
    case "big_button":
      return <BigButton {...props} />;
    case "squeeze":
      return <Squeeze {...props} />;
    case "dial":
      return <Dial {...props} />;
    case "wire":
      return <Wire {...props} />;
  }
}

function capture(e: PointerEvent<Element>) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic events: fine */
  }
}

// ---------------------------------------------------------------------------
// Crank: grab the handle and spin it round; each full turn ticks.
// ---------------------------------------------------------------------------

/** The pointer-event shape the crank reads (a React `PointerEvent` fits). */
export interface CrankPointerEvent {
  clientX: number;
  clientY: number;
  currentTarget: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
}

export interface CrankUi {
  now: () => number;
  /** The wheel's rotation in degrees. */
  spin: (deg: number) => void;
  /** The running count changed (show it, tick). */
  turns: (n: number) => void;
  /** Send this running count, for the order it belongs to (`null`: no order was live). */
  send: (n: number, orderId: string | null) => void;
}

/**
 * The crank's pointer and key handlers, on top of [`createCrank`]: turns add up across grabs within the
 * idle window and every grab that adds a turn sends the running total. The component wires these straight
 * to `onPointerDown` / `onPointerMove` / `onPointerUp` / `onKeyDown`.
 */
export function crankHandlers(ui: CrankUi) {
  const run = createCrank();
  let base = 0;
  let spin = 0;
  let shown = 0;
  let orderId: string | null = null;
  const show = (n: number) => {
    if (n === shown) return;
    shown = n;
    ui.turns(n);
  };
  const turnTo = (deg: number) => {
    spin = deg;
    ui.spin(deg);
  };
  return {
    down(e: CrankPointerEvent) {
      const r = e.currentTarget.getBoundingClientRect();
      run.grab(r.left + r.width / 2, r.top + r.height / 2, e.clientX, e.clientY, ui.now());
      base = spin;
      show(run.shown(ui.now()));
    },
    move(e: Pick<CrankPointerEvent, "clientX" | "clientY">) {
      const m = run.move(e.clientX, e.clientY, ui.now());
      if (!m) return;
      turnTo(base + m.swept);
      show(m.turns);
    },
    up() {
      const n = run.release(ui.now());
      if (n > 0) ui.send(n, orderId || null);
    },
    /** Enter / Space: one more turn, sent at once. */
    key() {
      const n = run.turn(ui.now());
      turnTo(spin + 360);
      show(n);
      ui.send(n, orderId || null);
    },
    /** The crank went quiet: drop the shown count back to 0 once the window has passed. */
    settle() {
      show(run.shown(ui.now()));
    },
    /**
     * The live order for this crank (`""`: none). A different one is an order boundary: the running count
     * starts over, so warm-up turns or a short attempt on an earlier order never add up into this one.
     */
    order(id: string) {
      if (id === orderId) return;
      orderId = id;
      run.reset();
      base = spin;
      show(0);
    },
  };
}

function Crank({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const [spin, setSpin] = useState(0);
  const [turns, setTurns] = useState(0);
  const latest = useRef({ onSend, show, play });
  latest.current = { onSend, show, play };
  const [crank] = useState(() =>
    crankHandlers({
      now: () => Date.now(),
      spin: setSpin,
      turns: (n) => {
        setTurns(n);
        if (n > 0) {
          buzz();
          latest.current.play("click");
        }
      },
      send: (n, orderId) => {
        latest.current.onSend(n, orderId);
        latest.current.show(n === 1 ? "1 TURN" : `${n} TURNS`);
      },
    }),
  );

  const orderId = order?.id ?? "";
  useEffect(() => crank.order(orderId), [orderId, crank]);

  // While a count shows, keep checking: it drops to 0 once the crank has sat idle for the window (a slow
  // drag can outlast one timer, so this re-checks rather than firing once).
  useEffect(() => {
    if (turns === 0) return;
    const t = setInterval(() => crank.settle(), CRANK_SETTLE_POLL_MS);
    return () => clearInterval(t);
  }, [turns, crank]);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    capture(e);
    crank.down(e);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    crank.key();
  };

  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <div
        className="s26-crank"
        role="button"
        tabIndex={0}
        aria-label={`${gadget.label}: crank. Spin the handle; Enter adds one turn.`}
        onPointerDown={down}
        onPointerMove={crank.move}
        onPointerUp={crank.up}
        onPointerCancel={crank.up}
        onKeyDown={key}
      >
        <svg viewBox="-60 -60 120 120" aria-hidden>
          <g className="s26-crank-wheel" style={{ transform: `rotate(${spin}deg)` }}>
            {Array.from({ length: 10 }, (_, i) => (
              <rect key={i} x={-7} y={-56} width={14} height={14} rx={3} transform={`rotate(${i * 36})`} className="s26-crank-tooth" />
            ))}
            <circle r={46} className="s26-crank-disc" />
            <circle r={30} className="s26-crank-inner" />
            <path d="M0 0 L0 -34" className="s26-crank-arm" />
            <circle cy={-34} r={12} className="s26-crank-knob" />
            <circle r={8} className="s26-crank-hub" />
          </g>
        </svg>
        <output className="s26-counter rr-numeral" data-testid={`save2026-turns-${gadget.id}`}>
          {turns}
          <small>{turns === 1 ? "turn" : "turns"}</small>
        </output>
      </div>
    </GadgetCard>
  );
}

// ---------------------------------------------------------------------------
// Lever: pull the ball-top handle down the slot until it CLUNKs.
// ---------------------------------------------------------------------------

function Lever({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const [pull, setPull] = useState(0);
  const start = useRef<number | null>(null);
  const fired = useRef(false);

  const yank = () => {
    if (fired.current) return;
    fired.current = true;
    onSend(true, order?.id ?? null);
    buzz(30);
    play("snap");
    show("CLUNK");
  };
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    capture(e);
    start.current = e.clientY;
    fired.current = false;
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    if (start.current === null) return;
    const p = leverProgress(start.current, e.clientY, LEVER_TRAVEL);
    setPull(p);
    if (leverYanked(p)) yank();
  };
  const up = () => {
    start.current = null;
    setPull(0);
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    fired.current = false;
    setPull(1);
    yank();
    setTimeout(() => setPull(0), 250);
  };

  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <div className="s26-lever" data-pulled={leverYanked(pull) || undefined}>
        <div className="s26-lever-slot" aria-hidden>
          <span className="s26-lever-catch" />
        </div>
        <button
          type="button"
          className="s26-lever-handle"
          style={{ ["--s26-pull" as string]: pull }}
          aria-label={`${gadget.label}: lever. Pull it down.`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
        >
          <span className="s26-lever-ball" aria-hidden />
          <span className="s26-lever-stick" aria-hidden />
        </button>
        <span className="s26-lever-hint" aria-hidden>
          PULL ▼
        </span>
      </div>
    </GadgetCard>
  );
}

// ---------------------------------------------------------------------------
// Big red button: hold it for two whole seconds (the ring fills).
// ---------------------------------------------------------------------------

function BigButton({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const [held, setHeld] = useState(0);
  const [hold] = useState(createHold);
  const tick = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(tick.current), []);

  const latestOrder = useRef(order);
  latestOrder.current = order;
  const complete = () => {
    onSend(true, latestOrder.current?.id ?? null);
    buzz(60);
    play("airhorn");
    show("BZZZT");
    setTimeout(() => setHeld(0), 300);
  };
  const press = () => {
    if (!hold.press(Date.now())) return;
    clearInterval(tick.current);
    tick.current = setInterval(() => {
      const now = Date.now();
      setHeld(hold.progress(now));
      if (hold.poll(now) === "done") {
        clearInterval(tick.current);
        complete();
      }
    }, 50);
  };
  const release = () => {
    const step = hold.release(Date.now());
    if (step === "idle") return;
    clearInterval(tick.current);
    if (step === "done") {
      setHeld(1);
      complete();
    } else {
      setHeld(0);
      show("HOLD IT LONGER!");
    }
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>, isDown: boolean) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (isDown && !e.repeat) press();
    if (!isDown) release();
  };

  const ring = 2 * Math.PI * 52;
  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <button
        type="button"
        className="s26-bigbtn"
        data-holding={held > 0 || undefined}
        aria-label={`${gadget.label}: big red button. Hold it down for 2 seconds.`}
        onPointerDown={(e) => {
          capture(e);
          press();
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={release}
        onKeyDown={(e) => key(e, true)}
        onKeyUp={(e) => key(e, false)}
        onContextMenu={(e) => e.preventDefault()}
      >
        <svg viewBox="-64 -64 128 128" aria-hidden>
          <circle r={60} className="s26-bigbtn-hazard" />
          <circle r={52} className="s26-bigbtn-track" />
          <circle r={52} className="s26-bigbtn-ring" strokeDasharray={`${held * ring} ${ring}`} transform="rotate(-90)" />
          <circle r={40} cy={6} className="s26-bigbtn-base" />
          <g className="s26-bigbtn-dome">
            <circle r={38} className="s26-bigbtn-cap" />
            <ellipse cx={-12} cy={-14} rx={12} ry={7} className="s26-bigbtn-shine" />
          </g>
        </svg>
        <span className="s26-bigbtn-word">{held > 0 ? `${Math.ceil((1 - held) * 2)}…` : "HOLD"}</span>
      </button>
    </GadgetCard>
  );
}

// ---------------------------------------------------------------------------
// Squeeze toy: squish it N times; the count sends when the squeaks stop.
// ---------------------------------------------------------------------------

export interface SqueezeUi {
  now: () => number;
  /** The order's running count changed (0: a new order, or none, started it over). */
  taps: (n: number) => void;
  /** Send this running count, for the order it belongs to (`null`: no order was live). */
  send: (n: number, orderId: string | null) => void;
}

/** What the squeeze knows of its live order: the local-clock deadline and, on a solo phone, the count. */
export interface SqueezeOrder {
  id: string;
  deadline: number | null;
  need?: number;
}

/**
 * The squeeze toy's count and its one send timer, owned here rather than by React renders. Within one order
 * the count only ever grows: every tap for that order counts, however it is spread out, and each send is the
 * running total (the server judges the latest total; a short one costs nothing). The count sends
 * `SQUEEZE_IDLE_MS` after the LAST tap however often the phone re-renders, never later than
 * `ORDER_DEADLINE_MARGIN_MS` before its order runs out (a tap after that sends at once), and at once when
 * the phone can see the count and it has been reached. A new order (or none) starts the count over.
 */
export function squeezeHandlers(ui: SqueezeUi) {
  let count = 0;
  let sent = 0;
  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let live: SqueezeOrder | null = null;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const flush = () => {
    stop();
    if (count === sent) return;
    sent = count;
    ui.send(count, live?.id ?? null);
  };
  const arm = () => {
    stop();
    if (count === sent) return;
    if (live?.need !== undefined && count >= live.need) return flush();
    const now = ui.now();
    const at = sendBy(lastAt + SQUEEZE_IDLE_MS, live?.deadline);
    if (now >= at) return flush();
    timer = setTimeout(flush, at - now);
  };
  return {
    /** One squeeze; returns the order's running count. */
    tap(): number {
      count = Math.min(SQUEEZE_MAX, count + 1);
      lastAt = ui.now();
      ui.taps(count);
      arm();
      return count;
    },
    /** The live order for this toy (`null`: none), from every frame. Only a different order starts the count over. */
    order(o: SqueezeOrder | null) {
      if ((o?.id ?? "") !== (live?.id ?? "")) {
        stop();
        if (count > 0) ui.taps(0);
        count = 0;
        sent = 0;
      }
      live = o;
      arm();
    },
    dispose: stop,
  };
}

function Squeeze({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const [taps, setTaps] = useState(0);
  const latest = useRef({ onSend, show });
  latest.current = { onSend, show };
  const [squeeze] = useState(() =>
    squeezeHandlers({
      now: () => Date.now(),
      taps: setTaps,
      send: (n, orderId) => {
        latest.current.onSend(n, orderId);
        latest.current.show(n === 1 ? "1 SQUEAK" : `${n} SQUEAKS`);
      },
    }),
  );
  useEffect(() => () => squeeze.dispose(), [squeeze]);
  const deadline = useOrderDeadline(order?.id, order?.remainingMs);
  const orderId = order?.id;
  const need = order?.need;
  useEffect(() => squeeze.order(orderId === undefined ? null : { id: orderId, deadline, need }), [squeeze, orderId, deadline, need]);

  const tap = () => {
    const n = squeeze.tap();
    buzz(8);
    play("boing", { detune: Math.min(n - 1, 8) * 60 });
  };

  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <button type="button" className="s26-squeeze" aria-label={`${gadget.label}: squeeze toy. Tap it to squeeze.`} onClick={tap}>
        <svg key={taps} viewBox="-60 -60 120 120" className="s26-squeeze-toy" data-squished={taps > 0 || undefined} aria-hidden>
          <ellipse cy={44} rx={40} ry={8} className="s26-squeeze-shadow" />
          <path d="M-44 30 Q-52 -30 -10 -44 Q30 -56 44 -14 Q54 26 30 38 Q0 48 -44 30 Z" className="s26-squeeze-body" />
          <path d="M-30 -24 Q-24 -36 -10 -38" className="s26-squeeze-shine" />
          <circle cx={-12} cy={-8} r={10} className="s26-eye" />
          <circle cx={14} cy={-10} r={12} className="s26-eye" />
          <circle cx={-10} cy={-6} r={4.5} className="s26-pupil" />
          <circle cx={17} cy={-7} r={5} className="s26-pupil" />
          <path d="M-8 16 Q4 26 18 14" className="s26-squeeze-mouth" />
        </svg>
        <output className="s26-counter rr-numeral" data-testid={`save2026-taps-${gadget.id}`}>
          {taps}
          <small>{taps === 1 ? "squeeze" : "squeezes"}</small>
        </output>
      </button>
    </GadgetCard>
  );
}

// ---------------------------------------------------------------------------
// Dial: twist the knob (or tap − / +) to a number 0-10.
// ---------------------------------------------------------------------------

export interface DialUi {
  now: () => number;
  /** The value the dial shows changed (a tap, a drag, or the server's value). */
  shown: (value: number) => void;
  /** Send this dial value, for the order it belongs to (`null`: no order was live). */
  send: (value: number, orderId: string | null) => void;
}

/** What the dial knows of its live order: the local-clock deadline. */
export interface DialOrder {
  id: string;
  deadline: number | null;
}

/**
 * The dial's shown value, its one queued value and its send timer, owned here rather than by React renders.
 * − / + taps settle into one send `DIAL_SETTLE_MS` after the last tap, but never later than
 * `ORDER_DEADLINE_MARGIN_MS` before the live order runs out (a tap after that sends at once), so the value the
 * player set before the deadline is the one the server judges (#81). A finished knob drag sends at once and
 * replaces any queued tap. The value the player set stays on the dial until the server reports it back: an echo
 * of an older send never undoes a newer tap. `server` is the gadget's `dialValue` from the latest frame.
 */
export function dialHandlers(ui: DialUi, server: number) {
  /** The value the player last set, until the server reports it back (`null`: the dial shows the server's). */
  let mine: number | null = null;
  let pending: number | null = null;
  let settleAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let live: DialOrder | null = null;
  const value = () => mine ?? server;
  const setMine = (v: number) => {
    mine = v;
    ui.shown(v);
  };
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const flush = () => {
    stop();
    if (pending === null) return;
    const v = pending;
    pending = null;
    ui.send(v, live?.id ?? null);
  };
  const arm = () => {
    stop();
    if (pending === null) return;
    const now = ui.now();
    const at = sendBy(settleAt, live?.deadline);
    if (now >= at) return flush();
    timer = setTimeout(flush, at - now);
  };
  return {
    /** The value the dial shows. */
    value,
    /** A − / + tap or arrow key: show and queue the next value; `null` at the end stop. */
    step(dir: 1 | -1): number | null {
      const v = clampDial(value() + dir);
      if (v === value()) return null;
      setMine(v);
      pending = v;
      settleAt = ui.now() + DIAL_SETTLE_MS;
      arm();
      return v;
    },
    /** The knob is being dragged to `v`: show it, send nothing yet. */
    turn(v: number) {
      setMine(clampDial(v));
    },
    /** A finished knob drag at `v`: show and send it now. */
    set(v: number) {
      setMine(clampDial(v));
      pending = value();
      flush();
    },
    /**
     * The gadget's `dialValue` from a frame. Only this phone's moves turn the dial (no other phone is sent the
     * gadget), and the server applies them in order, so until it reports the player's latest value, a different
     * one is the echo of an older send: showing it would undo the newer taps, and the next tap would build on it.
     */
    server(v: number) {
      if (v === server) return;
      server = v;
      if (mine === null) return ui.shown(v);
      if (v === mine) mine = null;
    },
    /** The live order for this dial (`null`: none), from every frame: its deadline can pull a queued send in. */
    order(o: DialOrder | null) {
      live = o;
      arm();
    },
    dispose: stop,
  };
}

function Dial({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const server = clampDial(gadget.dialValue ?? 0);
  const [value, setValue] = useState(server);
  const dragging = useRef<{ cx: number; cy: number } | null>(null);
  const latest = useRef({ onSend, show });
  latest.current = { onSend, show };
  const [dial] = useState(() =>
    dialHandlers(
      {
        now: () => Date.now(),
        shown: setValue,
        send: (v, orderId) => {
          latest.current.onSend(v, orderId);
          latest.current.show(`SET: ${v}`);
        },
      },
      server,
    ),
  );
  useEffect(() => () => dial.dispose(), [dial]);
  useEffect(() => dial.server(server), [dial, server]);
  const deadline = useOrderDeadline(order?.id, order?.remainingMs);
  const orderId = order?.id;
  useEffect(() => dial.order(orderId === undefined ? null : { id: orderId, deadline }), [dial, orderId, deadline]);

  const point = (x: number, y: number) => {
    const c = dragging.current;
    if (!c) return;
    const v = dialFromAngle(angleAround(c.cx, c.cy, x, y));
    if (v !== dial.value()) {
      buzz(6);
      play("click");
    }
    dial.turn(v);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    capture(e);
    const r = e.currentTarget.getBoundingClientRect();
    dragging.current = { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    point(e.clientX, e.clientY);
  };
  const up = () => {
    if (!dragging.current) return;
    dragging.current = null;
    dial.set(dial.value());
  };
  const step = (dir: 1 | -1) => {
    if (dial.step(dir) !== null) play("click");
  };

  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <div className="s26-dialbox">
        <button type="button" className="s26-dial-step" aria-label={`Turn ${gadget.label} down`} disabled={value <= DIAL_MIN} onClick={() => step(-1)}>
          −
        </button>
        <div
          className="s26-knob"
          role="slider"
          tabIndex={0}
          aria-label={`${gadget.label}: dial`}
          aria-valuemin={DIAL_MIN}
          aria-valuemax={DIAL_MAX}
          aria-valuenow={value}
          onPointerDown={down}
          onPointerMove={(e) => point(e.clientX, e.clientY)}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" || e.key === "ArrowRight") step(1);
            else if (e.key === "ArrowDown" || e.key === "ArrowLeft") step(-1);
          }}
        >
          <svg viewBox="-60 -60 120 120" aria-hidden>
            {Array.from({ length: DIAL_MAX + 1 }, (_, i) => {
              const a = (dialAngle(i) * Math.PI) / 180;
              return (
                <text key={i} x={Math.sin(a) * 50} y={-Math.cos(a) * 50} className="s26-knob-num" data-on={i === value || undefined}>
                  {i}
                </text>
              );
            })}
            <g className="s26-knob-cap" style={{ transform: `rotate(${dialAngle(value)}deg)` }}>
              <circle r={34} className="s26-knob-body" />
              {Array.from({ length: 12 }, (_, i) => (
                <rect key={i} x={-3} y={-37} width={6} height={8} rx={2} transform={`rotate(${i * 30})`} className="s26-knob-grip" />
              ))}
              <path d="M0 -30 L0 -12" className="s26-knob-pointer" />
            </g>
          </svg>
          <output className="s26-knob-value rr-numeral" data-testid={`save2026-dial-${gadget.id}`}>
            {value}
          </output>
        </div>
        <button type="button" className="s26-dial-step" aria-label={`Turn ${gadget.label} up`} disabled={value >= DIAL_MAX} onClick={() => step(1)}>
          +
        </button>
      </div>
    </GadgetCard>
  );
}

// ---------------------------------------------------------------------------
// Wire: drag the plug into a colored socket (or tap the socket).
// ---------------------------------------------------------------------------

function Wire({ gadget, wanted, order, onSend }: GadgetProps) {
  const { play } = useArcadeSfx();
  const [flash, show] = useFlash();
  const colors = gadget.wireColors ?? [];
  const sockets = useRef<Array<HTMLButtonElement | null>>([]);
  const [drag, setDrag] = useState<{ x0: number; y0: number; dx: number; dy: number } | null>(null);
  const [plugged, setPlugged] = useState<number | null>(null);
  const unplug = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(unplug.current), []);

  const plug = (i: number) => {
    const color = colors[i];
    if (color === undefined) return;
    onSend(i, order?.id ?? null);
    buzz(25);
    play("pop");
    show(`PLUGGED: ${color.toUpperCase()}`);
    setPlugged(i);
    clearTimeout(unplug.current);
    unplug.current = setTimeout(() => setPlugged(null), 1200);
  };
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    capture(e);
    setDrag({ x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0 });
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    setDrag(null);
    const boxes = sockets.current.map((s) => s?.getBoundingClientRect() ?? { left: 0, top: 0, right: -1, bottom: -1 });
    const i = socketAt(boxes, e.clientX, e.clientY);
    if (i >= 0) plug(i);
  };

  return (
    <GadgetCard gadget={gadget} wanted={wanted} flash={flash}>
      <div className="s26-wire" data-dragging={drag ? true : undefined}>
        <div className="s26-sockets">
          {colors.map((c, i) => (
            <button
              key={c}
              type="button"
              ref={(el) => {
                sockets.current[i] = el;
              }}
              className="s26-socket"
              data-plugged={plugged === i || undefined}
              style={{ ["--s26-wire" as string]: wireHex(c) }}
              aria-label={`Plug into the ${c} socket`}
              onClick={() => plug(i)}
            >
              <span className="s26-socket-hole" aria-hidden />
              <span className="s26-socket-name">{c.toUpperCase()}</span>
            </button>
          ))}
        </div>
        <div className="s26-plug-dock">
          <span className="s26-cable" aria-hidden />
          <button
            type="button"
            className="s26-plug"
            style={drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px) rotate(-8deg) scale(1.08)` } : undefined}
            aria-label={`${gadget.label}: wire plug. Drag it onto a socket, or tap a socket.`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => setDrag(null)}
          >
            <span className="s26-plug-prongs" aria-hidden />
            <span className="s26-plug-body" aria-hidden>
              PLUG
            </span>
          </button>
        </div>
      </div>
    </GadgetCard>
  );
}
