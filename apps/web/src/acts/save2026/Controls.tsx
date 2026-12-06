/**
 * #112 Sync Squads: the one big control on a squad member's phone, worked with touch or mouse (Pointer Events,
 * no device motion) and the keyboard. Four kinds: pull the lever, tap the button, spin the crank one full turn,
 * or hold the pad for 2 s (the phone times the hold). The gesture math lives in `gestures.ts`; these are thin
 * shells that animate it and call `onFire` once. HTML/SVG only (D-17).
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ControlKind, SquadPhase } from "@rewind-rumble/protocol";
import { crankGrab, crankMove, crankTurns, createHold, leverProgress, leverYanked, type CrankGrab } from "./gestures";

export interface ControlProps {
  kind: ControlKind;
  /** The one word on the control: its action, a tick once this phone acted, or the squad's beat. */
  label: string;
  /** The control takes a press (this phone's squad is open and it has not acted yet). */
  live: boolean;
  phase: SquadPhase;
  acted: boolean;
  /** Called once per gesture that completes while `live`. */
  onFire: () => void;
}

/** Lever slot travel in px at full size; a lever shrunk to its screen measures its own. */
export const LEVER_TRAVEL = 120;

function buzz(ms = 12) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* no haptics: fine */
  }
}

function capture(e: PointerEvent<Element>) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic events: fine */
  }
}

const isPress = (e: KeyboardEvent) => e.key === "Enter" || e.key === " ";

export function SquadControl(props: ControlProps) {
  const latest = useRef(props);
  latest.current = props;
  /** Fires only while live, read at the moment the gesture completes (a hold can outlast the attempt). */
  const fire = () => {
    if (!latest.current.live) return;
    buzz(30);
    latest.current.onFire();
  };
  const common = {
    "data-testid": "save2026-control",
    "data-kind": props.kind,
    "data-phase": props.phase,
    "data-acted": props.acted || undefined,
    "data-live": props.live || undefined,
    "aria-disabled": !props.live || undefined,
  } as const;
  return (
    <div className="s26-control-fit">
      {props.kind === "button" ? (
        <TapButton common={common} label={props.label} fire={fire} />
      ) : props.kind === "hold" ? (
        <HoldPad common={common} label={props.label} fire={fire} live={props.live} />
      ) : props.kind === "crank" ? (
        <Crank common={common} label={props.label} fire={fire} />
      ) : (
        <Lever common={common} label={props.label} fire={fire} />
      )}
    </div>
  );
}

type Common = Record<string, string | boolean | undefined>;

function Label({ text }: { text: string }) {
  return <span className="s26-control-label">{text}</span>;
}

// ---------------------------------------------------------------------------
// Button: one tap.
// ---------------------------------------------------------------------------

function TapButton({ common, label, fire }: { common: Common; label: string; fire: () => void }) {
  return (
    <button
      type="button"
      className="s26-control s26-tap"
      {...common}
      onPointerDown={(e) => {
        capture(e);
        fire();
      }}
      onKeyDown={(e) => {
        if (!isPress(e) || e.repeat) return;
        e.preventDefault();
        fire();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg viewBox="-64 -64 128 128" aria-hidden className="s26-control-toy">
        <circle r={60} className="s26-tap-rim" />
        <circle r={48} cy={6} className="s26-tap-base" />
        <g className="s26-tap-dome">
          <circle r={46} className="s26-tap-cap" />
          <ellipse cx={-16} cy={-20} rx={14} ry={8} className="s26-tap-shine" />
        </g>
      </svg>
      <Label text={label} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Hold pad: keep a finger on it for two seconds while the ring fills.
// ---------------------------------------------------------------------------

function HoldPad({ common, label, fire, live }: { common: Common; label: string; fire: () => void; live: boolean }) {
  const [held, setHeld] = useState(0);
  const [hold] = useState(createHold);
  const tick = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(tick.current), []);
  const done = () => {
    clearInterval(tick.current);
    setHeld(1);
    fire();
  };
  const press = () => {
    if (!live || !hold.press(Date.now())) return;
    buzz();
    clearInterval(tick.current);
    tick.current = setInterval(() => {
      const now = Date.now();
      setHeld(hold.progress(now));
      if (hold.poll(now) === "done") done();
    }, 50);
  };
  const release = () => {
    const step = hold.release(Date.now());
    if (step === "idle") return;
    if (step === "done") return done();
    clearInterval(tick.current);
    setHeld(0);
  };
  const ring = 2 * Math.PI * 54;
  return (
    <button
      type="button"
      className="s26-control s26-hold"
      data-holding={held > 0 || undefined}
      {...common}
      onPointerDown={(e) => {
        capture(e);
        press();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      onKeyDown={(e) => {
        if (!isPress(e)) return;
        e.preventDefault();
        if (!e.repeat) press();
      }}
      onKeyUp={(e) => {
        if (!isPress(e)) return;
        e.preventDefault();
        release();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg viewBox="-64 -64 128 128" aria-hidden className="s26-control-toy">
        <circle r={60} className="s26-hold-rim" />
        <circle r={54} className="s26-hold-track" />
        <circle r={54} className="s26-hold-ring" strokeDasharray={`${held * ring} ${ring}`} transform="rotate(-90)" />
        <circle r={42} className="s26-hold-pad" />
        <path d="M-14 8 q-10 -26 2 -30 q4 -1 6 4 l0 -12 q2 -8 9 -6 q5 2 5 8 l0 6 q3 -6 9 -3 q4 3 2 12 q8 -2 8 6 q-2 20 -20 24 q-14 2 -21 -9z" className="s26-hold-hand" />
      </svg>
      <Label text={label} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Crank: grab the handle and spin it one whole turn.
// ---------------------------------------------------------------------------

/** The pointer-event shape the crank reads (a React `PointerEvent` fits). */
export interface CrankPointerEvent {
  clientX: number;
  clientY: number;
  currentTarget: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
}

/**
 * The crank's pointer and key handlers: one full turn in a grab (either way) fires at once, mid-drag, and only
 * once per grab; a part turn let go early springs back. Enter / Space is one whole turn.
 */
export function crankControl(ui: { spin: (deg: number) => void; fire: () => void }) {
  let grab: CrankGrab | null = null;
  let base = 0;
  let spin = 0;
  let fired = false;
  const turnTo = (deg: number) => {
    spin = deg;
    ui.spin(deg);
  };
  return {
    down(e: CrankPointerEvent) {
      const r = e.currentTarget.getBoundingClientRect();
      grab = crankGrab(r.left + r.width / 2, r.top + r.height / 2, e.clientX, e.clientY);
      base = spin;
      fired = false;
    },
    move(e: Pick<CrankPointerEvent, "clientX" | "clientY">) {
      if (!grab) return;
      grab = crankMove(grab, e.clientX, e.clientY);
      turnTo(base + grab.total);
      if (!fired && crankTurns(grab) >= 1) {
        fired = true;
        ui.fire();
      }
    },
    up() {
      if (grab && !fired) turnTo(base);
      grab = null;
    },
    key() {
      turnTo(spin + 360);
      ui.fire();
    },
  };
}

function Crank({ common, label, fire }: { common: Common; label: string; fire: () => void }) {
  const [spin, setSpin] = useState(0);
  const fireRef = useRef(fire);
  fireRef.current = fire;
  const [crank] = useState(() => crankControl({ spin: setSpin, fire: () => fireRef.current() }));
  return (
    <div
      className="s26-control s26-crank"
      role="button"
      tabIndex={0}
      {...common}
      onPointerDown={(e) => {
        capture(e);
        crank.down(e);
      }}
      onPointerMove={crank.move}
      onPointerUp={crank.up}
      onPointerCancel={crank.up}
      onKeyDown={(e) => {
        if (!isPress(e) || e.repeat) return;
        e.preventDefault();
        crank.key();
      }}
    >
      <svg viewBox="-64 -64 128 128" aria-hidden className="s26-control-toy">
        <g className="s26-crank-wheel" style={{ transform: `rotate(${spin}deg)` }}>
          {Array.from({ length: 10 }, (_, i) => (
            <rect key={i} x={-7} y={-60} width={14} height={14} rx={3} transform={`rotate(${i * 36})`} className="s26-crank-tooth" />
          ))}
          <circle r={50} className="s26-crank-disc" />
          <circle r={33} className="s26-crank-inner" />
          <path d="M0 0 L0 -38" className="s26-crank-arm" />
          <circle cy={-38} r={13} className="s26-crank-knob" />
          <circle r={9} className="s26-crank-hub" />
        </g>
      </svg>
      <Label text={label} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lever: pull the ball-top handle down the slot past the catch.
// ---------------------------------------------------------------------------

/**
 * How far this lever's handle travels: its slot's height less the handle's. The lever shrinks to fit its screen,
 * so the pull it needs shrinks with it; `LEVER_TRAVEL` when there is no layout (tests).
 */
export function leverTravel(handle: Pick<HTMLElement, "offsetHeight" | "parentElement">): number {
  const box = handle.parentElement?.clientHeight ?? 0;
  const px = box - handle.offsetHeight;
  return px > 0 ? px : LEVER_TRAVEL;
}

function Lever({ common, label, fire }: { common: Common; label: string; fire: () => void }) {
  const [pull, setPull] = useState(0);
  const start = useRef<number | null>(null);
  const travel = useRef(LEVER_TRAVEL);
  const fired = useRef(false);
  const yank = () => {
    if (fired.current) return;
    fired.current = true;
    fire();
  };
  const up = () => {
    start.current = null;
    setPull(0);
  };
  return (
    <div className="s26-control s26-lever" data-pulled={leverYanked(pull) || undefined} {...common}>
      <div className="s26-lever-slot" aria-hidden>
        <span className="s26-lever-catch" />
      </div>
      <button
        type="button"
        className="s26-lever-handle"
        style={{ ["--s26-pull" as string]: pull }}
        aria-label={label}
        onPointerDown={(e) => {
          capture(e);
          start.current = e.clientY;
          travel.current = leverTravel(e.currentTarget);
          fired.current = false;
        }}
        onPointerMove={(e) => {
          if (start.current === null) return;
          const p = leverProgress(start.current, e.clientY, travel.current);
          setPull(p);
          if (leverYanked(p)) yank();
        }}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={(e) => {
          if (!isPress(e) || e.repeat) return;
          e.preventDefault();
          fired.current = false;
          setPull(1);
          yank();
          setTimeout(() => setPull(0), 250);
        }}
      >
        <span className="s26-lever-ball" aria-hidden />
        <span className="s26-lever-stick" aria-hidden />
      </button>
      <Label text={label} />
    </div>
  );
}
