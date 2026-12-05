/**
 * What the `/tv` lobby does when the show's stage cue changes (D-22/D-26): set swaps, reveal scatters, the Act 4
 * launch, the Finale crowning and the Hot Seat live-pick sprints, played once per TV (live), or shown in their end
 * state when this TV joined after they happened (settled).
 *
 * One ordered pass per cue: the set swap is the cue's first event (`cueEvents`), so it cancels the previous act's
 * stale sprints BEFORE this cue's own events start new ones (entering the Finale with champions both swaps the set
 * and starts the podium sprint in the same commit). Kept free of React and Rapier so the ordering, slot
 * assignment and timer cleanup are unit-testable with plain stand-ins.
 */
import * as THREE from "three";
import type { ArcadeSfxName } from "@rewind-rumble/design-system";
import { DECK_TOP, onDeck, type DeckLayout } from "../Island";
import { UP } from "../stage";
import { assignLiveSpots, planScatter, type AutoRun, type ScatterTarget, type XZ } from "./choreo";
import type { MarkerPlan } from "./pads";
import { CueTracker, livePickMoves, type DestKey, type StageCue } from "./cue";
import { clearOf, CROWN_RUN_MS, crownPlan, FAMILY_PHOTO_CUE, PODIUM, PODIUM_REACH, type SetDef, type StageClock } from "./defs";
import type { Footprint } from "./kit";
import { ridingRocket } from "./rocket";

type Vec = { x: number; y: number; z: number };

/** The slice of a Rapier body the director moves. */
export interface DirectedBody {
  readonly handle: number;
  translation(): Vec;
  linvel(): Vec;
  setTranslation(at: Vec, wake: boolean): void;
  setLinvel(v: Vec, wake: boolean): void;
}

/** The slice of a lobby chibi (`AvatarRuntime`) the director drives. */
export interface DirectedAvatar {
  body(): DirectedBody | null;
  autoRun: AutoRun;
  held: boolean;
  hold(on: boolean): void;
  bubble(text: string, ms?: number, loud?: boolean): void;
  kick(strength?: number): void;
  fling(v: THREE.Vector3, ms: number): void;
}

/** An Act 4 fin rider: carried from `base` on the climb, then flown along its peel `hop` onto the cloud. */
export interface Rider {
  a: DirectedAvatar;
  base: THREE.Vector3;
  peeled: boolean;
  hop?: { from: THREE.Vector3; v: THREE.Vector3; flightMs: number; at: number };
  released: boolean;
  landed: boolean;
}

/** What the director writes on the read-only `window.__rrLobby` test hook. */
export interface DirectorDebug {
  set?: string;
  scatter?: { key: string; mode: "live" | "settled"; at: number; targets: Record<string, [number, number]> };
  crown?: { champions: string[]; mode: "live" | "settled"; spots: Record<string, [number, number]> };
  photoCue?: number;
  livePicks?: { round: string | null; at: number; targets: Record<string, [number, number]> };
}

/** The live stage, read at call time (a timer may fire after a later swap). */
export interface DirectorStage {
  def: SetDef;
  footprints: readonly Footprint[];
  deck: DeckLayout;
}

export interface DirectorContext {
  registry: ReadonlyMap<string, DirectedAvatar>;
  clock: StageClock;
  stage: () => DirectorStage;
  /**
   * `cue`'s floor plan on the current set (`markerPlan`): marker centres, each D-29 pad's standing slots (filled
   * before the rings around its centre) and the pads themselves (overflow never spills onto another answer's pad).
   */
  plan: MarkerPlan;
  /** A clear drop spot for a body (the scene's respawn picker). */
  respawn: (body: DirectedBody, radius: number) => Vec;
  addFx: (kind: "poof" | "burst", at: THREE.Vector3, opts: { height: number; life: number }) => void;
  sfx: (name: ArcadeSfxName) => void;
  debug: DirectorDebug;
  /** Chibi capsule radius (spots and swaps keep it clear of furniture). */
  radius: number;
  now: number;
}

/** Where the set-swap POOF! blooms (open deck right of the coffee table). */
const SWAP_POOF = new THREE.Vector3(0.9, DECK_TOP + 1.2, 1.3);

/** A floor plan's identity: its rugs' standing slots and centres (pure data, so equal plans compare equal). */
const planKey = (plan: MarkerPlan): string => JSON.stringify([plan.centers, plan.slots]);

/** Rings searched around a wedged chibi for open deck (`nearestOpen`): out to 3 units, 0.1 apart, 24 bearings each. */
const NUDGE_STEP = 0.1;
const NUDGE_REACH = 3;
const NUDGE_BEARINGS = 24;

/** The open spot (`open`) nearest `from`, out to `NUDGE_REACH`, or null. */
export function nearestOpen(from: XZ, open: (x: number, z: number) => boolean): XZ | null {
  if (open(from[0], from[1])) return from;
  for (let d = NUDGE_STEP; d <= NUDGE_REACH + 1e-9; d += NUDGE_STEP)
    for (let i = 0; i < NUDGE_BEARINGS; i++) {
      const a = (i / NUDGE_BEARINGS) * Math.PI * 2;
      const x = from[0] + Math.cos(a) * d;
      const z = from[1] + Math.sin(a) * d;
      if (open(x, z)) return [x, z];
    }
  return null;
}

const toTargets = (list: ReadonlyArray<{ seat: string; at: XZ }>): Record<string, [number, number]> =>
  Object.fromEntries(list.map((t) => [t.seat, [t.at[0], t.at[1]]]));

/** Who calls the family photo: the lead champion still on the island, else any chibi. */
export function photoCaller<A>(champions: readonly string[], registry: ReadonlyMap<string, A>): A | undefined {
  return champions.map((id) => registry.get(id)).find((a) => a !== undefined) ?? registry.values().next().value;
}

export class StageDirector {
  private readonly tracker = new CueTracker();
  private lastCue: StageCue | null = null;
  /** Hot Seat spots handed out this round, in arrival order (seat → spot). */
  private live = new Map<string, ScatterTarget>();
  /** The floor plan the current spots were handed out on (`planKey`): a new roster tier re-lays the rugs. */
  private planAt = "";
  /** The deck tier the crowd last stood on. */
  private deckScale: number | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  /** The crowning's pending beats (its `success` sting, then the family-photo call): a swap cancels both. */
  private crownTimers: ReturnType<typeof setTimeout>[] = [];
  /** Settled reveal (late join / reload): spots the frame loop places each seat on once its body exists. */
  pendingPlace: { until: number; spots: Map<string, XZ> } = { until: 0, spots: new Map() };
  /** Act 4 fin riders, flown by the frame loop. */
  riders: Rider[] = [];

  /** Applies one cue: its set swap first, then its one-shot events, then Hot Seat live-pick sprints. */
  apply(cue: StageCue, ctx: DirectorContext): void {
    ctx.debug.set = cue.set;
    const prev = this.lastCue;
    const planAt = planKey(ctx.plan);
    // Same set, same round, but the floor plan moved under it: a guest joining (or the expected roster growing)
    // put the show on a bigger deck tier, which re-lays the set's furniture and its answer rugs.
    const relaid = prev !== null && prev.set === cue.set && prev.round === cue.round && planAt !== this.planAt;
    this.planAt = planAt;
    let swapped = false;
    let revealed = false;
    for (const ev of this.tracker.observe(cue)) {
      const live = ev.mode === "live";
      if (ev.key.startsWith("set:")) {
        // The very first cue a TV sees just mounts its set; later ones are real swaps.
        if (live) this.swap(ctx);
        swapped = true;
      } else if (ev.key.startsWith("reveal:") && cue.reveal) {
        this.reveal(cue, live, ctx);
        revealed = true;
      } else if (ev.key === "launch:act4") {
        this.launch(live, ctx);
      } else if (ev.key.startsWith("crown:")) {
        this.crown(cue, live, ctx);
      }
    }
    const scale = ctx.stage().deck.scale;
    if (this.deckScale !== null && scale !== this.deckScale && !swapped) this.regrade(ctx);
    this.deckScale = scale;
    if (relaid && !swapped && !revealed && cue.reveal) this.rescatter(cue, ctx);
    this.livePicks(cue, ctx, relaid && !swapped);
  }

  /** Stops every pending timer (scene unmount). */
  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.crownTimers = [];
  }

  private cancelCrown(): void {
    for (const t of this.crownTimers) {
      clearTimeout(t);
      this.timers.delete(t);
    }
    this.crownTimers = [];
  }

  private later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  private open(ctx: DirectorContext): (x: number, z: number) => boolean {
    const { footprints, deck } = ctx.stage();
    return (x, z) => onDeck(x, z, 0.7, deck.bounds) && clearOf(footprints, x, z, ctx.radius);
  }

  /** Set swap: cancel the old act's runs and rides, and drop anyone the new furniture would swallow onto open deck. */
  private swap(ctx: DirectorContext): void {
    const { footprints, deck } = ctx.stage();
    ctx.clock.launchAt = null;
    for (const r of this.riders) r.a.hold(false);
    this.riders = [];
    this.live = new Map();
    this.cancelCrown();
    for (const a of ctx.registry.values()) {
      a.autoRun.stop();
      const b = a.body();
      const p = b?.translation();
      if (!b || !p) continue;
      if (!clearOf(footprints, p.x, p.z, ctx.radius) || !onDeck(p.x, p.z, -0.2, deck.bounds)) {
        b.setTranslation(ctx.respawn(b, ctx.radius), true);
        b.setLinvel({ x: 0, y: -1, z: 0 }, true);
      }
    }
    ctx.addFx("poof", SWAP_POOF.clone(), { height: 3.4, life: 0.9 });
    ctx.sfx("whoosh");
  }

  /**
   * A deck-tier change: the set's furniture moved (the lobby's living room slides with the deck's back-left edge,
   * act sets re-lay their props), so a chibi standing where a block now is would be wedged inside it. Each one
   * steps to the nearest open spot (`nearestOpen`), or drops in like a respawn when there is none nearby.
   */
  private regrade(ctx: DirectorContext): void {
    const open = this.open(ctx);
    const { footprints } = ctx.stage();
    for (const a of ctx.registry.values()) {
      const b = a.body();
      const p = b?.translation();
      if (!b || !p || a.held || clearOf(footprints, p.x, p.z, ctx.radius)) continue;
      const at = nearestOpen([p.x, p.z], open);
      if (at) b.setTranslation({ x: at[0], y: Math.max(p.y, DECK_TOP), z: at[1] }, true);
      else b.setTranslation(ctx.respawn(b, ctx.radius), true);
      b.setLinvel({ x: 0, y: -1, z: 0 }, true);
    }
  }

  /** The reveal on screen when its rugs were re-laid: every voter re-runs to its own rug in the new layout. */
  private rescatter(cue: StageCue, ctx: DirectorContext): void {
    const reveal = cue.reveal!;
    const plan = planScatter(reveal, ctx.plan.centers, this.open(ctx), ctx.plan.slots, ctx.plan.pads);
    const mode = ctx.debug.scatter?.key === reveal.key ? ctx.debug.scatter.mode : "settled";
    ctx.debug.scatter = { key: reveal.key, mode, at: Date.now(), targets: toTargets(plan) };
    if (this.pendingPlace.spots.size > 0 && ctx.now < this.pendingPlace.until) {
      this.pendingPlace = { until: this.pendingPlace.until, spots: new Map(plan.map((t) => [t.seat, t.at])) };
      return;
    }
    for (const t of plan) {
      const a = ctx.registry.get(t.seat);
      if (!a || a.held) continue;
      a.autoRun.start(t.at, ctx.now);
    }
  }

  private reveal(cue: StageCue, live: boolean, ctx: DirectorContext): void {
    const reveal = cue.reveal!;
    const plan = planScatter(reveal, ctx.plan.centers, this.open(ctx), ctx.plan.slots, ctx.plan.pads);
    ctx.debug.scatter = { key: reveal.key, mode: live ? "live" : "settled", at: Date.now(), targets: toTargets(plan) };
    if (live) {
      ctx.clock.revealAt = ctx.clock.wall;
      for (const t of plan) {
        const a = ctx.registry.get(t.seat);
        if (!a || a.held) continue;
        a.autoRun.start(t.at, ctx.now);
        a.kick(0.6);
      }
      ctx.sfx("whoosh");
      if (cue.set === "act1_receipts") this.later(() => ctx.sfx("pop"), 380);
    } else {
      ctx.clock.revealAt = null;
      this.pendingPlace = { until: ctx.now + 6000, spots: new Map(plan.map((t) => [t.seat, t.at])) };
    }
  }

  private launch(live: boolean, ctx: DirectorContext): void {
    if (!live) {
      ctx.clock.launchAt = null;
      return;
    }
    ctx.clock.launchAt = ctx.clock.wall;
    this.riders = [];
    for (const a of ctx.registry.values()) {
      const p = a.body()?.translation();
      if (!p || !ridingRocket(p)) continue;
      a.autoRun.stop();
      a.hold(true);
      a.bubble("🚀 Hang on!", 2200, true);
      this.riders.push({ a, base: new THREE.Vector3(p.x, p.y, p.z), peeled: false, released: false, landed: false });
    }
    ctx.sfx("whoosh");
  }

  /** D-26: the champions sprint up onto the Winner's Podium, hold the moment, then call the family photo. */
  private crown(cue: StageCue, live: boolean, ctx: DirectorContext): void {
    const plan = crownPlan(cue.champions, ctx.now, this.open(ctx));
    for (const { seat, at, top } of plan.runs) {
      const a = ctx.registry.get(seat);
      const p = a?.body()?.translation();
      if (!a || !p) continue;
      a.bubble("👑 CHAMPION!", 6500, true);
      // A top-tier spot only counts once the runner stands up there; near the podium it hops the steps.
      const climb =
        top > DECK_TOP + 0.05
          ? { y: () => a.body()?.translation().y ?? top, top, center: [PODIUM.x, PODIUM.z] as const, reach: PODIUM_REACH + 0.9 }
          : undefined;
      // Settled (a reload into the finale) runs too: placing would drop them inside the podium's collider.
      if (!a.held) a.autoRun.start(at, ctx.now, CROWN_RUN_MS, climb);
      if (live) {
        a.kick(1.4);
        ctx.addFx("burst", new THREE.Vector3(p.x, p.y, p.z).addScaledVector(UP, 3.4), { height: 2.8, life: 1.1 });
      }
    }
    ctx.debug.crown = { champions: [...cue.champions], mode: live ? "live" : "settled", spots: toTargets(plan.runs) };
    if (!live) return;
    this.cancelCrown();
    ctx.sfx("fanfare");
    const { registry, stage, debug } = ctx;
    this.crownTimers = [
      this.later(() => ctx.sfx("success"), 450),
      this.later(() => {
        if (stage().def.id !== "finale_awards") return;
        // One caller, not a bubble per chibi: 28 stacked speech bubbles bury the podium (and the champion).
        photoCaller(cue.champions, registry)?.bubble(FAMILY_PHOTO_CUE, 4200, true);
        debug.photoCue = Date.now();
        ctx.sfx("whoosh");
      }, plan.photoAt - ctx.now),
    ];
  }

  /**
   * D-26 Hot Seat: a seat whose phone just picked (or switched) sprints to that coaster now, not at the reveal.
   * When the rugs were just re-laid (`relaid`), every seat already standing on one re-runs to its rug's new spots,
   * in its original arrival order, ahead of this cue's own new picks.
   */
  private livePicks(cue: StageCue, ctx: DirectorContext, relaid = false): void {
    const moves = livePickMoves(this.lastCue, cue);
    if (this.lastCue?.round !== cue.round) this.live = new Map();
    this.lastCue = cue;
    const fresh = moves.map((m) => m.seat);
    const kept = relaid ? [...this.live.keys()].filter((seat) => !fresh.includes(seat)) : [];
    if (kept.length + fresh.length === 0) return;
    const { held, targets } = assignLiveSpots(
      relaid ? new Map() : this.live,
      cue.livePicks,
      [...kept, ...fresh],
      ctx.plan.centers,
      this.open(ctx),
      ctx.plan.slots,
      ctx.plan.pads,
    );
    this.live = held;
    for (const t of targets) {
      const a = ctx.registry.get(t.seat);
      if (!a || a.held) continue;
      a.autoRun.start(t.at, ctx.now);
    }
    ctx.debug.livePicks = { round: cue.round, at: Date.now(), targets: toTargets(targets) };
  }
}
