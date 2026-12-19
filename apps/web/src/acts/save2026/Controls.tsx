/**
 * Shared Orders: the one big control on a squad member's phone, worked with touch or mouse (Pointer Events,
 * no device motion) and the keyboard. Seven kinds: pull the lever, tap the button, spin the crank one full turn,
 * hold the pad for 2 s (the phone times the hold), and (DER-75) pump it 5 times, flip all 3 switches on, or slide
 * the igniter across. The gesture math lives in `gestures.ts`; these are thin shells that animate it and call
 * `onFire` once. A fire that did not go through (`onFire` returns `false`, a dropped send) leaves a multi-step
 * control (pump, switches, slider) live, to fire again. HTML/SVG only (D-17).
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ControlKind, CoopSquad, SquadPhase } from "@rewind-rumble/protocol";
import { useArcadeSfx } from "@rewind-rumble/design-system";
import {
  allFlipped,
  crankGrab,
  crankMove,
  crankTurns,
  createHold,
  flipSwitch,
  leverProgress,
  leverYanked,
  PUMP_TAPS,
  pumpFull,
  pumpTap,
  SLIDER_KEY_STEP,
  sliderLocked,
  sliderProgress,
  switchesOff,
  type CrankGrab,
} from "./gestures";

export interface ControlProps {
  kind: ControlKind;
  /** The one word on the control: its action, a tick once this phone acted, or the squad's beat. */
  label: string;
  /** The control takes a press (this phone's squad is open and it has not acted yet). */
  live: boolean;
  phase: SquadPhase;
  acted: boolean;
  /** Called once per gesture that completes while `live`; `false` when the press did not go through (retry). */
  onFire: () => boolean | void;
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

function capture(e: { pointerId: number; currentTarget: { setPointerCapture?(id: number): void } }) {
  try {
    e.currentTarget.setPointerCapture?.(e.pointerId);
  } catch {
    /* synthetic events: fine */
  }
}

const isPress = (e: KeyboardEvent) => e.key === "Enter" || e.key === " ";

export function SquadControl(props: ControlProps) {
  const latest = useRef(props);
  latest.current = props;
  /**
   * Fires only while live, read at the moment the gesture completes (a hold can outlast the attempt). `false` when
   * nothing went out (not live, or the send dropped), so the control stays ready to fire again.
   */
  const fire = (): boolean => {
    if (!latest.current.live) return false;
    buzz(30);
    return latest.current.onFire() !== false;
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
      ) : props.kind === "pump" ? (
        <Pump common={common} label={props.label} fire={fire} live={props.live} />
      ) : props.kind === "switches" ? (
        <Switches common={common} label={props.label} fire={fire} live={props.live} />
      ) : props.kind === "slider" ? (
        <Slider common={common} label={props.label} fire={fire} live={props.live} />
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

/** The pointer and key events the hold pad reads (React's `PointerEvent` / `KeyboardEvent` fit). */
export interface HoldPointerEvent {
  pointerId: number;
  currentTarget: { setPointerCapture?(id: number): void };
}
export interface HoldKeyEvent {
  key: string;
  repeat: boolean;
  preventDefault(): void;
}

/** What the hold pad hears from the window while held. */
export interface HoldWindowEvents {
  pointerEnd(pointerId: number): void;
  /** The page went away (window `blur`, or the document turned hidden): any live hold is dropped. */
  blur(): void;
}

export interface HoldPadUi {
  now: () => number;
  /** A new hold may start (the squad is open and this phone has not acted). */
  canStart?: () => boolean;
  /** Start (`true`) or stop the progress poll that calls `tick()`. */
  ticking: (on: boolean) => void;
  /** The ring's fill, 0 … 1. */
  progress: (p: number) => void;
  /** A full 2s hold (once per press). */
  done: () => void;
  /** Let go too soon. */
  early: () => void;
  /** Listen on the window while a hold is live; returns the unsubscribe (see [`watchWindowForHold`]). */
  watch?: (on: HoldWindowEvents) => () => void;
}

type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * Window `pointerup` / `pointercancel` (with their `pointerId`) and `blur`, plus the document's `visibilitychange`
 * to hidden (reported as `blur`), until the returned unsubscribe.
 */
export function watchWindowForHold(win: Listenable, on: HoldWindowEvents, doc?: Listenable & { hidden: boolean }): () => void {
  const end = (e: Event) => on.pointerEnd((e as Event & { pointerId: number }).pointerId);
  const blur = () => on.blur();
  const visibility = () => {
    if (doc?.hidden) on.blur();
  };
  win.addEventListener("pointerup", end);
  win.addEventListener("pointercancel", end);
  win.addEventListener("blur", blur);
  doc?.addEventListener("visibilitychange", visibility);
  return () => {
    win.removeEventListener("pointerup", end);
    win.removeEventListener("pointercancel", end);
    win.removeEventListener("blur", blur);
    doc?.removeEventListener("visibilitychange", visibility);
  };
}

/**
 * Only the finger (or key) that started a hold can end it: its pointerup (on the pad or the window), a real
 * pointercancel, or a lost capture. pointerleave and every other finger are ignored. A key hold ends only on the
 * keyup of its own key and is dropped, never sent, when focus leaves. Any hold is dropped, never sent, when the page
 * goes away (window blur, tab hidden): its finger's pointerup may never reach the page.
 */
export function holdPadHandlers(ui: HoldPadUi) {
  const hold = createHold();
  let owner: number | "key" | null = null;
  let heldKey: string | null = null;
  let unwatch: (() => void) | null = null;
  const end = () => {
    owner = null;
    heldKey = null;
    unwatch?.();
    unwatch = null;
    ui.ticking(false);
  };
  const release = (who: number | "key") => {
    if (who !== owner) return;
    const step = hold.release(ui.now());
    end();
    if (step === "done") ui.done();
    else if (step === "early") ui.early();
  };
  const cancel = (who: "key" | "any") => {
    if (owner === null || (who === "key" && owner !== "key")) return;
    hold.cancel();
    end();
    ui.early();
  };
  const cancelKey = () => cancel("key");
  const press = (who: number | "key") => {
    if (owner !== null || ui.canStart?.() === false || !hold.press(ui.now())) return;
    owner = who;
    unwatch = ui.watch?.({ pointerEnd: (id) => release(id), blur: () => cancel("any") }) ?? null;
    ui.ticking(true);
  };
  const key = (e: HoldKeyEvent, isDown: boolean) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (isDown && !e.repeat && owner === null) {
      press("key");
      if (owner === "key") heldKey = e.key;
    }
    if (!isDown && e.key === heldKey) release("key");
  };
  return {
    tick() {
      const now = ui.now();
      ui.progress(hold.progress(now));
      if (hold.poll(now) === "done") {
        end();
        ui.done();
      }
    },
    /** Unmount: drop any live hold and its window listeners, sending nothing. */
    dispose() {
      if (owner === null) return;
      hold.cancel();
      end();
    },
    props: {
      onPointerDown: (e: HoldPointerEvent) => {
        if (owner !== null) return;
        capture(e);
        press(e.pointerId);
      },
      onPointerUp: (e: HoldPointerEvent) => release(e.pointerId),
      onPointerCancel: (e: HoldPointerEvent) => release(e.pointerId),
      onLostPointerCapture: (e: HoldPointerEvent) => release(e.pointerId),
      onKeyDown: (e: HoldKeyEvent) => key(e, true),
      onKeyUp: (e: HoldKeyEvent) => key(e, false),
      onBlur: cancelKey,
      onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
    },
  };
}

function HoldPad({ common, label, fire, live }: { common: Common; label: string; fire: () => void; live: boolean }) {
  const [held, setHeld] = useState(0);
  const tick = useRef<ReturnType<typeof setInterval>>(undefined);
  const latest = useRef({ fire, live });
  latest.current = { fire, live };
  const [hold] = useState(() =>
    holdPadHandlers({
      now: () => Date.now(),
      canStart: () => latest.current.live,
      ticking: (on) => {
        clearInterval(tick.current);
        if (on) {
          buzz();
          tick.current = setInterval(() => hold.tick(), 50);
        }
      },
      progress: setHeld,
      done: () => {
        setHeld(1);
        latest.current.fire();
      },
      early: () => setHeld(0),
      watch: (on) => watchWindowForHold(window, on, document),
    }),
  );
  useEffect(
    () => () => {
      hold.dispose();
      clearInterval(tick.current);
    },
    [hold],
  );
  const ring = 2 * Math.PI * 54;
  return (
    <button type="button" className="s26-control s26-hold" data-holding={held > 0 || undefined} {...common} {...hold.props}>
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

// ---------------------------------------------------------------------------
// DER-75 Pump: tap the fuel pump 5 times; each pump fills one bar of the meter.
// ---------------------------------------------------------------------------

/**
 * The pump's taps: each one (while `canPump`) adds a bar; the fifth fires, once. Taps once it fired are ignored;
 * a fire that did not go through (`fire` returns `false`) keeps the pump full and the next tap fires again.
 */
export function pumpControl(ui: { pumps: (n: number) => void; fire: () => boolean | void; canPump?: () => boolean }) {
  let n = 0;
  let fired = false;
  return {
    tap() {
      if (fired || ui.canPump?.() === false) return;
      if (!pumpFull(n)) {
        n = pumpTap(n);
        ui.pumps(n);
      }
      if (pumpFull(n)) fired = ui.fire() !== false;
    },
  };
}

function Pump({ common, label, fire, live }: { common: Common; label: string; fire: () => boolean; live: boolean }) {
  const [pumps, setPumps] = useState(0);
  const { play } = useArcadeSfx();
  const latest = useRef({ fire, live });
  latest.current = { fire, live };
  const [pump] = useState(() =>
    pumpControl({
      pumps: (n) => {
        setPumps(n);
        buzz();
        play("pop", { volume: 0.5 });
      },
      fire: () => latest.current.fire(),
      canPump: () => latest.current.live,
    }),
  );
  return (
    <button
      type="button"
      className="s26-control s26-pump"
      data-pumps={pumps}
      data-full={pumpFull(pumps) || undefined}
      {...common}
      onPointerDown={(e) => {
        capture(e);
        pump.tap();
      }}
      onKeyDown={(e) => {
        if (!isPress(e) || e.repeat) return;
        e.preventDefault();
        pump.tap();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg viewBox="-64 -64 128 128" aria-hidden className="s26-control-toy">
        <rect x={-60} y={-60} width={120} height={120} rx={24} className="s26-pump-rim" />
        <g key={pumps} className="s26-pump-plunger">
          <rect x={-30} y={-28} width={60} height={13} rx={6.5} className="s26-pump-handle" />
          <rect x={-5} y={-16} width={10} height={18} className="s26-pump-rod" />
        </g>
        <rect x={-24} y={0} width={48} height={26} rx={7} className="s26-pump-body" />
        <rect x={-14} y={6} width={28} height={8} rx={3} className="s26-pump-window" />
        {Array.from({ length: PUMP_TAPS }, (_, i) => (
          <rect key={i} x={-51 + i * 21} y={33} width={18} height={20} rx={4} className="s26-pump-bar" data-on={i < pumps || undefined} />
        ))}
      </svg>
      <Label text={label} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// DER-75 Switches: flip all three toggles on (a switch stays on once flipped).
// ---------------------------------------------------------------------------

/**
 * The three switches: each flip (while `canFlip`) turns one on; the last one on fires, once. A fire that did not go
 * through (`fire` returns `false`) leaves all three on, and flipping any of them fires again.
 */
export function switchesControl(ui: { flipped: (on: boolean[]) => void; fire: () => boolean | void; canFlip?: () => boolean }) {
  let on = switchesOff();
  let fired = false;
  return {
    flip(i: number) {
      if (fired || on[i] === undefined || ui.canFlip?.() === false) return;
      if (!on[i]) {
        on = flipSwitch(on, i);
        ui.flipped(on);
      } else if (!allFlipped(on)) return;
      if (allFlipped(on)) fired = ui.fire() !== false;
    },
  };
}

function Switches({ common, label, fire, live }: { common: Common; label: string; fire: () => boolean; live: boolean }) {
  const [on, setOn] = useState(switchesOff);
  const { play } = useArcadeSfx();
  const latest = useRef({ fire, live });
  latest.current = { fire, live };
  const [panel] = useState(() =>
    switchesControl({
      flipped: (next) => {
        setOn(next);
        buzz();
        play("click", { volume: 0.7 });
      },
      fire: () => latest.current.fire(),
      canFlip: () => latest.current.live,
    }),
  );
  return (
    <div className="s26-control s26-switches" role="group" aria-label={label} data-all={allFlipped(on) || undefined} {...common}>
      <div className="s26-switch-row">
        {on.map((x, i) => (
          <button
            key={i}
            type="button"
            className="s26-switch"
            aria-label={`Switch ${i + 1}`}
            aria-pressed={x}
            data-on={x || undefined}
            onPointerDown={(e) => {
              capture(e);
              panel.flip(i);
            }}
            onKeyDown={(e) => {
              if (!isPress(e) || e.repeat) return;
              e.preventDefault();
              panel.flip(i);
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <span className="s26-switch-knob" aria-hidden />
          </button>
        ))}
      </div>
      <Label text={label} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// DER-75 Slider: drag the igniter handle across its track; past 85% it locks in.
// ---------------------------------------------------------------------------

/** Slider travel in px at full size; a slider shrunk to its screen measures its own. */
export const SLIDER_TRAVEL = 140;

/** How far this slider's handle travels: its track's width less the handle's (`SLIDER_TRAVEL` with no layout). */
export function sliderTravel(track: Pick<HTMLElement, "clientWidth"> | null, knob: Pick<HTMLElement, "offsetWidth"> | null): number {
  const px = (track?.clientWidth ?? 0) - (knob?.offsetWidth ?? 0);
  return px > 0 ? px : SLIDER_TRAVEL;
}

/**
 * The slider's pointer and key handlers. A drag (from wherever the handle sits) moves it with the finger; past
 * `SLIDER_LOCK` it locks at the end and fires at once, mid-drag, and only once. Let go short and it springs back.
 * ArrowRight / ArrowLeft nudge it a quarter; Enter / Space slides it all the way. A fire that did not go through
 * (`fire` returns `false`) springs it back unlocked, to slide again.
 */
export function sliderControl(ui: { slide: (p: number) => void; fire: () => boolean | void; canSlide?: () => boolean }) {
  let start: number | null = null;
  let from = 0;
  let at = 0;
  let travel = SLIDER_TRAVEL;
  let locked = false;
  const to = (p: number) => {
    at = p;
    ui.slide(p);
  };
  const lock = () => {
    start = null;
    to(1);
    locked = ui.fire() !== false;
    if (!locked) to(0);
  };
  return {
    down(x: number, travelPx: number) {
      if (locked || ui.canSlide?.() === false) return;
      start = x;
      from = at;
      travel = travelPx;
    },
    move(x: number) {
      if (start === null || locked) return;
      const p = sliderProgress(start, x, travel, from);
      if (sliderLocked(p)) lock();
      else to(p);
    },
    up() {
      if (start === null) return;
      start = null;
      if (!locked) to(0);
    },
    /** A key press; `true` when the slider used it. */
    key(key: string): boolean {
      if (locked || ui.canSlide?.() === false) return false;
      if (key === "Enter" || key === " ") lock();
      else if (key === "ArrowRight" || key === "ArrowUp") {
        const p = Math.min(1, at + SLIDER_KEY_STEP);
        if (sliderLocked(p)) lock();
        else to(p);
      } else if (key === "ArrowLeft" || key === "ArrowDown") to(Math.max(0, at - SLIDER_KEY_STEP));
      else return false;
      return true;
    },
  };
}

/** One pointer on the slider's track; its handlers read only these fields. */
export interface SliderPointerEvent {
  pointerId: number;
  clientX: number;
  currentTarget: { setPointerCapture?(id: number): void };
}

/**
 * The slider track's pointer handlers: only the pointer that started the drag moves it or lets it go; a second
 * finger landing mid-drag is ignored, and its lift, cancel or lost capture never ends the first one's drag.
 */
export function sliderPointerHandlers(slider: Pick<ReturnType<typeof sliderControl>, "down" | "move" | "up">, travel: () => number) {
  let active: number | null = null;
  const end = (e: Pick<SliderPointerEvent, "pointerId">) => {
    if (e.pointerId !== active) return;
    active = null;
    slider.up();
  };
  return {
    onPointerDown(e: SliderPointerEvent) {
      if (active !== null) return;
      active = e.pointerId;
      capture(e);
      slider.down(e.clientX, travel());
    },
    onPointerMove(e: Pick<SliderPointerEvent, "pointerId" | "clientX">) {
      if (e.pointerId === active) slider.move(e.clientX);
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
  };
}

/** The slider's lightning-bolt goal: drawn, not a glyph, so the control's text stays its one word. */
function Bolt() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="s26-slider-goal" focusable="false">
      <path d="M13.5 1.5 3.5 13.6h6.9L8.9 22.5l11.6-13.3h-7.2z" />
    </svg>
  );
}

/** The `Slider` component's hooks into `sliderControl`: snaps, then hands back whether the send went through. */
export function sliderUi(slide: (p: number) => void, snap: () => void, latest: { current: { fire: () => boolean; live: boolean } }) {
  return {
    slide,
    fire: () => {
      snap();
      return latest.current.fire();
    },
    canSlide: () => latest.current.live,
  };
}

function Slider({ common, label, fire, live }: { common: Common; label: string; fire: () => boolean; live: boolean }) {
  const [slid, setSlid] = useState(0);
  const { play } = useArcadeSfx();
  const track = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const latest = useRef({ fire, live });
  latest.current = { fire, live };
  const [slider] = useState(() => sliderControl(sliderUi(setSlid, () => play("snap", { volume: 0.7 }), latest)));
  const [pointer] = useState(() => sliderPointerHandlers(slider, () => sliderTravel(track.current, knob.current)));
  const locked = sliderLocked(slid);
  return (
    <div
      className="s26-control s26-slider"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(slid * 100)}
      data-locked={locked || undefined}
      {...common}
      onKeyDown={(e) => {
        if (e.repeat && (e.key === "Enter" || e.key === " ")) return;
        if (slider.key(e.key)) e.preventDefault();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={track} className="s26-slider-track" {...pointer}>
        <span className="s26-slider-fill" aria-hidden style={{ ["--s26-slide" as string]: slid }} />
        <Bolt />
        <span ref={knob} className="s26-slider-knob" aria-hidden style={{ ["--s26-slide" as string]: slid }} />
      </div>
      <Label text={label} />
    </div>
  );
}

/** A safety interlock stays down only while this pointer or key is held. */
export function SafetyPad({ live, holding, change }: { live: boolean; holding: boolean; change: (down: boolean) => void }) {
  const activePointerId = useRef<number | null>(null);
  const keyHeld = useRef(false);
  const down = useRef(false);
  const latest = useRef(change);
  latest.current = change;

  const set = useCallback((value: boolean) => {
    if (down.current === value) return;
    down.current = value;
    latest.current(value);
  }, []);

  const clear = useCallback(() => {
    activePointerId.current = null;
    keyHeld.current = false;
    set(false);
  }, [set]);

  useEffect(() => {
    if (!live) clear();
    return clear;
  }, [live, clear]);

  function releasePointer({ pointerId }: { pointerId: number }) {
    if (activePointerId.current !== pointerId) return;
    activePointerId.current = null;
    if (!keyHeld.current) set(false);
  }

  return <div className="s26-control-fit">
    <button type="button" className="s26-control s26-tap" data-testid="save2026-control" data-kind="hold" data-live={live || undefined}
      aria-pressed={holding} disabled={!live}
      onPointerDown={e => {
        if (!live || activePointerId.current !== null) return;
        activePointerId.current = e.pointerId;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        set(true);
      }}
      onPointerUp={releasePointer} onLostPointerCapture={releasePointer} onPointerCancel={releasePointer}
      onBlur={clear} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        if (!live || (e.key !== " " && e.key !== "Enter")) return;
        keyHeld.current = true;
        set(true);
      }}
      onKeyUp={e => {
        if (e.key !== " " && e.key !== "Enter") return;
        keyHeld.current = false;
        if (activePointerId.current === null) set(false);
      }}>
      <span className="s26-control-label">{holding ? "HOLDING" : "HOLD"}</span>
    </button>
  </div>;
}

/** Mounted per attempt. Reconnects during a running window join immediately. */
export function useSyncCountdown(order?: CoopSquad) {
  const active = order?.orderKind === "all_hands" && order.phase === "open" && !order.members.some(m => m.acted);
  const [count, setCount] = useState(3);
  useEffect(() => {
    if (!active || count === 0) return;
    const timer = window.setTimeout(() => setCount(count - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [active, count]);
  return active ? count : 0;
}
