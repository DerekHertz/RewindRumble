/**
 * In the 28-player finale a held Simple arrow walked Grandma Rose 0.04–0.15 units in 1.2 s, every
 * heading. She stood inside the crowd a reveal scatter leaves behind (`planScatter` packs it `MIN_SPOT_GAP`
 * apart, and cousins who hopped a pile stand on heads), and every cousin weighed what she did.
 *
 * Steps the real Rapier engine with the 28-player deck's colliders and the scene's capsule, and drives every
 * chibi in `LobbyChibi`'s per-frame order: physics step, `steerFrame` (the stick or an auto-run's, a stuck hop, and
 * the `Footing`'s steering weight and brink brace), then steer toward that stick. Idle cousins get no steering.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext, RapierRigidBody } from "@react-three/rapier";
import { CHIBI_CAPSULE, CHIBI_RADIUS, GRAVITY, GROUND_AWAY, GROUND_RIGHT, JUMP_COOLDOWN_MS, JUMP_SPEED, RUN_SPEED, spendJump } from "./layout";
import { brinkAhead, Footing, OFF_FEET, STEER_WEIGHT, steerFrame } from "./footing";
import { deckLayout, deckScaleFor, DECK_TOP } from "../../kit3d/Island";
import { CHIBI_GROUPS, groundGap, isGrounded, islandColliders, jumpResets, SUPPORT_BALL_RADIUS } from "../../kit3d/islandColliders";
import { SET_DEFS } from "../../kit3d/sets/defs";
import { ARRIVE_DIST, assignLiveSpots, AUTO_RUN_MS, AutoRun, HOME_SLACK, planScatter, steerVelocity, type ScatterTarget, type XZ } from "../../kit3d/sets/choreo";
import type { DestKey } from "../../kit3d/sets/cue";
import { blastOf, FALL_SUPPORT_Y } from "../../lib/lobbyMath";

type Rapier = RapierContext["rapier"];
let R: Rapier;

beforeAll(async () => {
  // `@dimforge/rapier3d-compat` is `@react-three/rapier`'s own dependency (not hoisted): resolve it from there.
  const fromR3r = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
  const mod = (await import(pathToFileURL(fromR3r.resolve("@dimforge/rapier3d-compat")).href)) as { default?: Rapier } & Rapier;
  R = mod.default ?? mod;
  await R.init();
});

const CAPSULE = CHIBI_CAPSULE;
const FEET = CAPSULE[0] + CAPSULE[1];
const DT = 1 / 60;
/** The journey's Simple-arrow hold. */
const HOLD_MS = 1200;
const DECK = deckLayout(deckScaleFor(28));

/** The phone stick (x = screen-right, y = away from the camera) as the TV steers it (`LobbyScene` move). */
const stick = (x: number, y: number) => ({ x: GROUND_RIGHT.x * x + GROUND_AWAY.x * y, z: GROUND_RIGHT.z * x + GROUND_AWAY.z * y });
const ARROWS = { "↑": stick(0, 1), "↓": stick(0, -1), "←": stick(-1, 0), "→": stick(1, 0) } as const;
type Arrow = keyof typeof ARROWS;
const NO_STICK = { x: 0, z: 0 };

interface Chibi {
  body: RapierRigidBody;
  footing: Footing;
  input: { x: number; z: number };
  /** Riding the Act 4 rocket (`LobbyChibi`'s `held` branch). */
  held: boolean;
  /** Scripted motion is driving it (a toot or yeet window, a launch). */
  busy: boolean;
  /** A reveal's run to its spot (`StageDirector`), steering while the stick is idle. */
  autoRun: AutoRun;
  collider: { collisionGroups(): number; setCollisionGroups(groups: number): void };
  /** `runtime.jump`'s air budget and cooldown. */
  airJumps: number;
  lastJump: number;
}

/**
 * The finale deck for 28 players, and `LobbyChibi`'s frame for every chibi on it. `fps` is the TV's frame rate:
 * physics steps at a fixed 1/60 s, several times per frame when the TV renders slower (a loaded 28-player finale).
 */
function finaleWorld(fps = 60, deck = DECK) {
  const steps = Math.round(60 / fps);
  const frameDt = steps * DT;
  const frameMs = frameDt * 1000;
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of islandColliders(false, deck, SET_DEFS.finale_awards.ledge)) {
    const desc = R.ColliderDesc.cuboid(...args)
      .setTranslation(...position)
      .setFriction(friction)
      .setFrictionCombineRule(frictionCombineRule)
      .setCollisionGroups(collisionGroups);
    world.createCollider(desc, ground);
  }
  const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  const ball = new R.Ball(SUPPORT_BALL_RADIUS);
  const all: Chibi[] = [];
  const chibi = (x: number, z: number, y = DECK_TOP + 0.02): Chibi => {
    const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
    const collider = world.createCollider(
      R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1).setCollisionGroups(CHIBI_GROUPS),
      b,
    );
    const c: Chibi = {
      body: b as unknown as RapierRigidBody,
      footing: new Footing(),
      input: { ...NO_STICK },
      held: false,
      busy: false,
      autoRun: new AutoRun(),
      collider,
      airJumps: 0,
      lastJump: -Infinity,
    };
    all.push(c);
    return c;
  };
  const w = world as unknown as RapierContext["world"];
  let now = 0;
  /** The JUMP button (`runtime.jump`), pressed between frames as a phone message arrives. */
  const jump = (c: Chibi) => {
    const b = c.body;
    if (now - c.lastJump < JUMP_COOLDOWN_MS) return;
    const spent = spendJump(c.airJumps, jumpResets(w, ray, ball, b));
    if (spent === null) return;
    c.airJumps = spent;
    c.lastJump = now;
    c.footing.drive();
    const v = b.linvel();
    b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
  };
  /** One frame: the physics step, then each chibi's `LobbyChibi` frame. */
  const frame = () => {
    now += frameMs;
    for (let i = 0; i < steps; i++) world.step();
    for (const c of all) {
      const b = c.body;
      if (c.held) {
        c.footing.update(b, OFF_FEET, frameDt, () => false);
        continue;
      }
      const p = b.translation();
      const overVoid = p.y < FALL_SUPPORT_Y;
      const grounded = isGrounded(w, ball, b, groundGap(w, ray, b, 40));
      const s = steerFrame(c.footing, b, c.collider, {
        input: c.input,
        autoRun: c.autoRun,
        at: [p.x, p.z],
        vy: b.linvel().y,
        now,
        grounded,
        overVoid,
        busy: c.busy || c.autoRun.active,
        launching: false,
        dt: frameDt,
        voidAhead: (dx, dz, ahead) => brinkAhead(w, ray, b, dx, dz, ahead),
        jump: () => jump(c),
      });
      if (Math.hypot(s.x, s.z) > 0.05 && !overVoid) b.setLinvel(steerVelocity(b.linvel(), s, RUN_SPEED, Math.min(1, frameDt * 9)), true);
    }
  };
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += frameMs) frame();
  };
  /** Holds `arrow` on `me` for `ms`, then lets go and settles; returns how far it walked. */
  const hold = (me: Chibi, arrow: Arrow, ms = HOLD_MS) => {
    const from = { ...me.body.translation() };
    me.input = { ...ARROWS[arrow] };
    run(ms);
    me.input = { ...NO_STICK };
    run(300);
    const to = me.body.translation();
    return Math.hypot(to.x - from.x, to.z - from.z);
  };
  return { world, w, ray, chibi, frame, run, hold, jump, frameMs, now: () => now };
}

/**
 * The crowd: the real scatter spots of 20 seats that picked one marker (the journey's lopsided unanimous pick), plus
 * `piled` cousins dropped onto the first ring's heads. The first seat stands on the marker itself, ringed in on
 * every side. `unweighted`: the walker steers without its steering weight, as before #88.
 */
function crowdWorld(piled: number, unweighted = false) {
  const f = finaleWorld();
  const picks = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`seat-${String(i).padStart(2, "0")}`, "choice:c0" as const]));
  // Grandma Rose's finale spot in the failing run (merge-gate log f9630e5c, verify-drive.log:456).
  const plan = planScatter({ picks }, { "choice:c0": [0.91, 4.87] });
  const crowd = plan.map((t) => f.chibi(t.at[0], t.at[1]));
  for (let i = 0; i < piled; i++) {
    const [x, z] = plan[1 + (i % 6)]!.at;
    crowd.push(f.chibi(x + 0.1, z - 0.1, DECK_TOP + 2 + i * 1.5));
  }
  f.run(3000);
  const me = crowd[0]!;
  if (unweighted) me.footing.update = () => {};
  return { ...f, me, crowd, walk: (arrow: Arrow, ms = HOLD_MS) => f.hold(me, arrow, ms) };
}

/** Unit vector of `arrow` on the ground and how far a point `at` is from the island rim along it. */
function towardRim(arrow: Arrow, at: readonly [number, number]) {
  const a = ARROWS[arrow];
  const n = Math.hypot(a.x, a.z);
  const d = { x: a.x / n, z: a.z / n };
  const { island } = DECK;
  const edge = (p: number, dv: number, lo: number, hi: number) => (dv > 0 ? (hi - p) / dv : dv < 0 ? (lo - p) / dv : Infinity);
  return { d, rim: Math.min(edge(at[0], d.x, island.x0, island.x1), edge(at[1], d.z, island.z0, island.z1)) };
}

/**
 * An idle cousin `inside` units from the island rim along `arrow`, the walker 0.9 behind it (one scatter gap),
 * starting from the open deck's centre line.
 */
function rimWorld(arrow: Arrow, inside: number, fps = 60) {
  const f = finaleWorld(fps);
  const centre = [DECK.plane.cx, DECK.plane.cz] as const;
  const { d, rim } = towardRim(arrow, centre);
  const spot = [centre[0] + d.x * (rim - inside), centre[1] + d.z * (rim - inside)] as const;
  const cousin = f.chibi(spot[0], spot[1]);
  const me = f.chibi(spot[0] - d.x * 0.9, spot[1] - d.z * 0.9);
  f.run(1000);
  let lowest = Infinity;
  /** The cousin's least distance to the rim ahead (its start is `inside`). */
  let closest = inside;
  const watch = (ms: number, jumpAt?: number) => {
    for (let i = 0, t = 0; t < ms; t += f.frameMs, i++) {
      if (i === jumpAt) f.jump(me);
      f.frame();
      const c = cousin.body.translation();
      lowest = Math.min(lowest, c.y);
      closest = Math.min(closest, rim - ((c.x - centre[0]) * d.x + (c.z - centre[1]) * d.z));
    }
  };
  /**
   * Holds `arrow` for `ms` (pressing JUMP before physics frame `jumpAt` of the hold, if given), lets go, then
   * watches 2 s more; returns the cousin's lowest height.
   */
  const shove = (ms: number, jumpAt?: number) => {
    me.input = { ...ARROWS[arrow] };
    watch(ms, jumpAt);
    me.input = { ...NO_STICK };
    watch(2000);
    return lowest;
  };
  /** The walker comes down on the cousin's head from a jump's height, stick held toward the rim. */
  const landOnHead = (ms: number) => {
    const at = cousin.body.translation();
    me.body.setTranslation({ x: at.x - d.x * 0.3, y: at.y + 2.6, z: at.z - d.z * 0.3 }, true);
    me.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    return shove(ms);
  };
  return { ...f, me, cousin, shove, landOnHead, closest: () => closest };
}

const PILES = [0, 6, 14] as const;
/** How far a contact may press a standing chibi into the deck for a frame or two. */
const SQUISH = 0.15;

describe("issue #88: a held arrow walks a chibi out of a packed crowd", () => {
  it("guards the repro: without the steering weight, the ringed-in chibi barely moves on any arrow", () => {
    for (const piled of PILES) {
      const { world, walk } = crowdWorld(piled, true);
      const legs = (Object.keys(ARROWS) as Arrow[]).map((a) => walk(a));
      // Free on open deck the same hold walks about 6 units.
      expect(Math.max(...legs), `${piled} piled: ${legs.map((l) => l.toFixed(2))}`).toBeLessThan(1);
      world.free();
    }
  });

  it("every arrow walks the ringed-in chibi at least 1.5 units in the journey's 1.2 s hold, piles of cousins included", () => {
    for (const piled of PILES) {
      const { world, walk } = crowdWorld(piled);
      for (const arrow of Object.keys(ARROWS) as Arrow[]) {
        expect(walk(arrow), `${piled} piled, ${arrow}`).toBeGreaterThan(1.5);
      }
      world.free();
    }
  });

  it("the weight is on only while the stick is held: an idle chibi is as light as its cousins again", () => {
    const { world, me, crowd, frame, walk } = crowdWorld(0);
    const base = crowd[1]!.body.mass();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    // Rapier recomputes a body's mass on the next step.
    const massAfter = (input: { x: number; z: number }) => {
      me.input = { ...input };
      frame();
      frame();
      return me.body.mass();
    };
    expect(massAfter(ARROWS["↑"])).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(massAfter(NO_STICK)).toBeCloseTo(base, 5);
    expect(massAfter(ARROWS["←"])).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(massAfter(NO_STICK)).toBeCloseTo(base, 5);
    walk("↑");
    expect(me.body.mass()).toBeCloseTo(base, 5);
    world.free();
  });

  it("a rocket rider is ordinary weight again once carried, even if it boarded with the stick held", () => {
    const { world, me, crowd, frame } = crowdWorld(0);
    const base = crowd[1]!.body.mass();
    me.input = { ...ARROWS["→"] };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base * STEER_WEIGHT, 5);
    // Picked up by the rocket mid-stride; the player lets go of the stick during the ride.
    me.held = true;
    me.input = { ...NO_STICK };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    // Still carried, stick held again: a rider never shoves the others aboard at the steering weight.
    me.input = { ...ARROWS["↑"] };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    world.free();
  });

  it("a steering chibi that lands on a cousin's head stays on top, and the cousin stays on the deck", () => {
    const { world, crowd, run } = crowdWorld(0);
    const cousin = crowd[1]!.body;
    const c = cousin.translation();
    const me = crowd[0]!;
    me.body.setTranslation({ x: c.x, y: c.y + 3, z: c.z }, true);
    me.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    // A barely-held stick (just over the dead zone): the weight is on, but it hardly walks.
    me.input = { x: ARROWS["↑"].x * 0.06, z: ARROWS["↑"].z * 0.06 };
    run(600);
    expect(me.body.translation().y).toBeGreaterThan(cousin.translation().y + 1.5);
    expect(Math.abs(cousin.translation().y - DECK_TOP)).toBeLessThan(0.05);
    world.free();
  });
});

describe("PR #89 review: a held arrow never shoves another chibi off the island", () => {
  it("replay: an idle cousin 2.3 inside the rim stays on deck through a 1.2 s ↓ hold", () => {
    const { world, shove } = rimWorld("↓", 2.3);
    expect(shove(HOLD_MS)).toBeGreaterThan(DECK_TOP - 0.05);
    world.free();
  });

  it("any arrow, any distance from the rim, even a 3 s hold: the shoved cousin stays on deck", () => {
    for (const arrow of Object.keys(ARROWS) as Arrow[]) {
      for (const inside of [1, 2.3, 4]) {
        for (const ms of [HOLD_MS, 3000]) {
          const { world, shove } = rimWorld(arrow, inside);
          expect(shove(ms), `${arrow} ${inside} inside, ${ms} ms`).toBeGreaterThan(DECK_TOP - 0.05);
          world.free();
        }
      }
    }
  });

  it("review round 1 replay: a walker jumping into an idle cousin 0.7 inside the rim never knocks it off", () => {
    for (const jumpAt of [0, 1]) {
      const { world, cousin, shove } = rimWorld("↓", 0.7);
      expect(shove(HOLD_MS, jumpAt), `JUMP before frame ${jumpAt}`).toBeGreaterThan(DECK_TOP - 0.05);
      expect(cousin.body.translation().y, `JUMP before frame ${jumpAt}`).toBeCloseTo(DECK_TOP, 1);
      world.free();
    }
  });

  it("sweep: walks, held jumps and head landings never knock an idle cousin off, nor leave it hovering, at 60, 20 and 10 fps", () => {
    const actions = {
      "hold 1.2 s": (r: ReturnType<typeof rimWorld>) => r.shove(HOLD_MS),
      "hold 3 s": (r: ReturnType<typeof rimWorld>) => r.shove(3000),
      ...Object.fromEntries([0, 1, 5, 15].map((at) => [`hold + JUMP @${at}`, (r: ReturnType<typeof rimWorld>) => r.shove(HOLD_MS, at)])),
      "land on its head": (r: ReturnType<typeof rimWorld>) => r.landOnHead(HOLD_MS),
    };
    const failed: string[] = [];
    let runs = 0;
    for (const fps of [60, 20, 10])
    for (const arrow of Object.keys(ARROWS) as Arrow[]) {
      for (const inside of [0.5, 0.7, 1]) {
        for (const [name, act] of Object.entries(actions)) {
          const r = rimWorld(arrow, inside, fps);
          const lowest = act(r);
          const y = r.cousin.body.translation().y;
          const closest = r.closest();
          runs++;
          // Carried past the rim, sunk below the deck (beyond the 1–3 frame squish of an 8x walker sliding down its
          // side as it lands), or left hanging above the deck once everyone has settled. At 20 fps and up it plants
          // with its whole capsule still over the deck (less contact slop); at 10 fps a hit from a standstill can
          // carry it most of a frame's shove before it is moving at all, so only the deck is promised there.
          const footprint = fps >= 20 ? CHIBI_RADIUS - 0.05 : 0;
          if (closest <= footprint || lowest < DECK_TOP - SQUISH || Math.abs(y - DECK_TOP) > 0.05) {
            failed.push(`${fps} fps ${arrow} ${inside} ${name}: rim ${closest.toFixed(2)}, lowest ${lowest.toFixed(2)}, end ${y.toFixed(2)}`);
          }
          r.world.free();
        }
      }
    }
    console.log(`sweep: ${runs - failed.length}/${runs} kept the cousin on deck`);
    expect(failed).toEqual([]);
  });

  it("a tooter flying out of its own blast into an idle cousin past the blast's reach never knocks it off, even at 10 fps", () => {
    const failed: string[] = [];
    for (const fps of [60, 20, 10]) {
      for (const mega of [false, true]) {
        for (const inside of [0.5, 0.7, 1]) {
          const { radius } = blastOf(mega);
          for (const gap of [radius + 0.2, radius + 1.5]) {
            const r = rimWorld("↓", inside, fps);
            const { d } = towardRim("↓", [DECK.plane.cx, DECK.plane.cz]);
            const at = r.cousin.body.translation();
            // `LobbyScene`'s toot: the tooter at full run gets the blast's kick along its heading and a toot window.
            r.me.body.setTranslation({ x: at.x - d.x * gap, y: at.y, z: at.z - d.z * gap }, true);
            const kick = RUN_SPEED + (mega ? 9 : 6);
            r.me.body.setLinvel({ x: d.x * kick, y: mega ? 5 : 3, z: d.z * kick }, true);
            r.me.busy = true;
            r.run(700);
            r.me.busy = false;
            r.run(2000);
            const y = r.cousin.body.translation().y;
            if (r.closest() <= 0 || Math.abs(y - DECK_TOP) > 0.05) failed.push(`${fps} fps ${mega ? "mega" : "toot"} ${inside} inside, ${gap.toFixed(1)} back: rim ${r.closest().toFixed(2)}, end ${y.toFixed(2)}`);
            r.world.free();
          }
        }
      }
    }
    expect(failed).toEqual([]);
  });

  it("the walker's own stick still walks it off the edge, and a toot blast still knocks a braced cousin off", () => {
    const { world, me, cousin, shove, run } = rimWorld("↓", 1);
    shove(HOLD_MS);
    expect(cousin.footing.isBraced).toBe(true);
    // A lone walker beside the cousin keeps going over the rim on its own stick.
    const { d } = towardRim("↓", [0, 0]);
    const at = cousin.body.translation();
    me.body.setTranslation({ x: at.x + d.z * 1.5, y: at.y, z: at.z - d.x * 1.5 }, true);
    me.input = { ...ARROWS["↓"] };
    run(2000);
    expect(me.body.translation().y).toBeLessThan(FALL_SUPPORT_Y);
    me.input = { ...NO_STICK };
    // `LobbyScene`'s blast sets the cousin's velocity and starts its yeet window.
    cousin.busy = true;
    cousin.body.setLinvel({ x: d.x * 8, y: 3, z: d.z * 8 }, true);
    run(900);
    expect(cousin.body.translation().y).toBeLessThan(FALL_SUPPORT_Y);
    world.free();
  });

  it("a chibi's own run still carries it over the edge after the stick lets go: jumping, or coasting on the deck", () => {
    for (const jumps of [true, false]) {
      const f = finaleWorld();
      const centre = [DECK.plane.cx, DECK.plane.cz] as const;
      const { d, rim } = towardRim("↓", centre);
      const along = (p: { x: number; z: number }) => (p.x - centre[0]) * d.x + (p.z - centre[1]) * d.z;
      const me = f.chibi(centre[0] + d.x * (rim - 3), centre[1] + d.z * (rim - 3));
      f.run(500);
      me.input = { ...ARROWS["↓"] };
      while (along(me.body.translation()) < rim - (jumps ? 1.2 : 0.1)) f.frame();
      if (jumps) {
        f.jump(me);
        f.frame();
      }
      // The player lets go: it is still moving on its own run, nobody shoved it.
      me.input = { ...NO_STICK };
      f.run(1500);
      expect(me.footing.isBraced, jumps ? "jump" : "coast").toBe(false);
      expect(me.body.translation().y, jumps ? "jump" : "coast").toBeLessThan(FALL_SUPPORT_Y);
      f.world.free();
    }
  });
});

/**
 * DER-127: a Hot Seat tap starts its chibi's run to a landing spot (`StageDirector.livePicks`) from inside the crowd
 * that earlier rounds left on the pad: in the gate's probe five idle cousins stood 0.84–0.98 away, touching it on
 * every side, and the next ones 1.05 and more. Here the six around it `gap` apart (the capsule is 0.84 wide), on a
 * hex grid, and with `outer` the six next-nearest too (√3 · `gap` out), on the open deck; a run of `dist` along
 * `heading`; the TV at `fps`. `before` changes the runner before it starts.
 */
function boxedInRun(gap: number, outer: boolean, dist: number, heading: number, fps: number, before?: (me: Chibi) => void) {
  const f = finaleWorld(fps);
  const c = [DECK.plane.cx, DECK.plane.cz] as const;
  const me = f.chibi(c[0], c[1]);
  const cousins: Chibi[] = [];
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const at = [c[0] + (i + j / 2) * gap, c[1] + (j * gap * Math.sqrt(3)) / 2] as const;
      const r = Math.hypot(at[0] - c[0], at[1] - c[1]) / gap;
      if (r > 0.5 && r < (outer ? 1.8 : 1.1)) cousins.push(f.chibi(at[0], at[1]));
    }
  }
  f.run(1500);
  before?.(me);
  const from = me.body.translation();
  const target = [from.x + Math.cos(heading) * dist, from.z + Math.sin(heading) * dist] as const;
  const started = f.now();
  me.autoRun.start(target, started);
  let highest = -Infinity;
  while (me.autoRun.active && f.now() - started < AUTO_RUN_MS + 1000) {
    f.frame();
    highest = Math.max(highest, me.body.translation().y);
  }
  const at = me.body.translation();
  const ms = f.now() - started;
  const left = Math.hypot(at.x - target[0], at.z - target[1]);
  f.run(1000);
  const offDeck = cousins.filter((k) => Math.abs(k.body.translation().y - DECK_TOP) > 0.05).length;
  f.world.free();
  return { ms, left, highest, offDeck };
}

const BOXED_IN = [0.84, 0.9].flatMap((gap) =>
  [false, true].flatMap((outer) => [2.2, 3].flatMap((dist) => [0, 1, 2, 3].map((h) => ({ gap, outer, dist, heading: (h * Math.PI) / 6 })))),
);
const boxedInLabel = (b: (typeof BOXED_IN)[number]) =>
  `gap ${b.gap}, ${b.outer ? 12 : 6} cousins, a ${b.dist} run at ${Math.round((b.heading * 180) / Math.PI)}°`;

describe("DER-127: an auto-run shoves through a packed crowd like a held stick", () => {
  it("guards the repro: weighing only the phone stick, the boxed-in runner climbs onto its cousins' heads", () => {
    // The order before the fix: the footing saw the phone stick (idle), not the auto-run's.
    const phoneStickOnly = (me: Chibi) => {
      const update = me.footing.update.bind(me.footing);
      me.footing.update = (b, s, dt, voidAhead) => update(b, { ...s, steering: s.steering && Math.hypot(me.input.x, me.input.z) > 0.05 }, dt, voidAhead);
    };
    for (const b of BOXED_IN) {
      const run = boxedInRun(b.gap, b.outer, b.dist, b.heading, 60, phoneStickOnly);
      expect(run.highest, boxedInLabel(b)).toBeGreaterThan(DECK_TOP + 1);
    }
  });

  it("the boxed-in runner stays on its feet, reaches its spot within 1.5 s, and every cousin stays on the deck, at 60 and 20 fps", () => {
    const failed: string[] = [];
    for (const fps of [60, 20]) {
      for (const b of BOXED_IN) {
        const run = boxedInRun(b.gap, b.outer, b.dist, b.heading, fps);
        if (run.highest > DECK_TOP + 0.1 || run.ms > 1500 || run.left > ARRIVE_DIST || run.offDeck > 0) {
          failed.push(`${fps} fps ${boxedInLabel(b)}: ${run.ms.toFixed(0)} ms, ${run.left.toFixed(2)} left, highest ${run.highest.toFixed(2)}, ${run.offDeck} cousins off the deck`);
        }
      }
    }
    expect(failed).toEqual([]);
  });
});

/** The expected party (10–12 players): its deck tier. */
const PARTY = 11;
const PARTY_DECK = deckLayout(deckScaleFor(PARTY));
/** How long the vote stays open after the last tap before the GM reveals, in the rush below. */
const VOTE_AFTER_LAST_TAP_MS = 8000;

/** A tiny seeded shuffle (mulberry32), so every rush is the same on every run. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let a = seed + 0x6d2b79f5;
  const rand = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * PR #176 review: a Hot Seat vote at a real party. `PARTY` chibis stand in a ring around two pads and tap in a seeded
 * order `tapMs` apart; most pick the far pad, so their runs cross the other pad and the spots already taken on the
 * way. Each tap goes through `StageDirector.livePicks`' own steps: `assignLiveSpots`, then a held run. Returns, at the
 * reveal, every chibi's distance from its reserved spot, its height, and whether it still runs.
 */
function pickRush(fps: number, seed: number, tapMs = 120, before?: (all: Chibi[]) => void) {
  const f = finaleWorld(fps, PARTY_DECK);
  const c = [PARTY_DECK.plane.cx, PARTY_DECK.plane.cz] as const;
  const centers: Partial<Record<DestKey, XZ>> = { "choice:c0": [c[0] - 1.6, c[1]], "choice:c1": [c[0] + 1.6, c[1]] };
  const seats = Array.from({ length: PARTY }, (_, i) => `seat-${String(i).padStart(2, "0")}`);
  const chibis = new Map<string, Chibi>();
  const picks: Record<string, DestKey> = {};
  seats.forEach((seat, i) => {
    const a = (i / PARTY) * Math.PI * 2 + seed * 0.37;
    const at = [c[0] + Math.cos(a) * 3.4, c[1] + Math.sin(a) * 3.4] as const;
    chibis.set(seat, f.chibi(at[0], at[1]));
    // Two in three cross to the far pad; the rest pick the near one.
    const far = i % 3 !== 2;
    picks[seat] = (at[0] < c[0]) === far ? "choice:c1" : "choice:c0";
  });
  // Cousins who have not voted yet, idling between and beside the pads: the runners bump them into the holders.
  const idle = [c, [c[0] - 1.6, c[1] + 1.5], [c[0] + 1.6, c[1] - 1.5]].map(([x, z]) => f.chibi(x!, z!));
  f.run(1000);
  before?.([...chibis.values()]);
  let held = new Map<string, ScatterTarget>();
  const live: Record<string, DestKey> = {};
  for (const seat of shuffled(seats, seed)) {
    live[seat] = picks[seat]!;
    const next = assignLiveSpots(held, live, [seat], centers);
    held = next.held;
    for (const t of next.targets) chibis.get(t.seat)!.autoRun.start(t.at, f.now(), undefined, undefined, { hold: true });
    f.run(tapMs);
  }
  f.run(VOTE_AFTER_LAST_TAP_MS);
  const out = seats.map((seat) => {
    const me = chibis.get(seat)!;
    const p = me.body.translation();
    const spot = held.get(seat)!.at;
    return { seat, off: Math.hypot(p.x - spot[0], p.z - spot[1]), y: p.y, running: me.autoRun.active };
  });
  for (const [i, k] of idle.entries()) out.push({ seat: `idle-${i}`, off: 0, y: k.body.translation().y, running: false });
  f.world.free();
  return out;
}

/** Every rush: 8 tap orders, the taps all at once, 120 ms or 400 ms apart, the TV at 60 or 20 fps. */
const RUSHES = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((seed) => [0, 120, 400].flatMap((tapMs) => [60, 20].map((fps) => ({ seed, tapMs, fps }))));

/** The chibis a rush leaves off their spots, on a head, or still running at the reveal. */
function rushFailures(hook?: (k: Chibi) => void): string[][] {
  return RUSHES.map(({ seed, tapMs, fps }) =>
    pickRush(fps, seed, tapMs, hook && ((all) => all.forEach(hook)))
      .filter((x) => x.off > HOME_SLACK || x.y > DECK_TOP + 0.1 || x.running)
      .map((x) => `seed ${seed}, taps ${tapMs} ms apart, ${fps} fps: ${x.seat} ${x.off.toFixed(2)} off, y ${x.y.toFixed(2)}${x.running ? ", still running" : ""}`),
  );
}

/** The fix taken out: runs bump every chibi and nobody walks back. */
const unfixed = (k: Chibi) => {
  k.autoRun.settle = () => {};
  k.collider = { collisionGroups: () => 0, setCollisionGroups: () => {} };
};

describe("PR #176 review: chibis holding Hot Seat spots never shove each other off them", () => {
  it("guards the repro: with runs that bump every chibi and no walk back, every rush leaves someone off its spot", () => {
    const clean = rushFailures(unfixed)
      .map((bad, i) => ({ ...RUSHES[i]!, bad: bad.length }))
      .filter((r) => r.bad === 0);
    expect(clean).toEqual([]);
  });

  it("crossing runs at an 11-player party: at the reveal every voter stands on its own spot, nobody on a head", () => {
    expect(rushFailures().flat()).toEqual([]);
  });

  it("a holder a cousin's held stick shoves off walks back to its spot once the cousin lets go", () => {
    for (const walkBack of [true, false]) {
      const f = finaleWorld(60, PARTY_DECK);
      const spot = [PARTY_DECK.plane.cx, PARTY_DECK.plane.cz] as const;
      const holder = f.chibi(spot[0], spot[1]);
      const cousin = f.chibi(spot[0] - 1.5, spot[1]);
      if (!walkBack) holder.autoRun.settle = () => {};
      f.run(500);
      holder.autoRun.start(spot, f.now(), undefined, undefined, { hold: true });
      f.run(300);
      expect(holder.autoRun.active).toBe(false);
      // The cousin's player holds the stick straight through the holder for the journey's 1.2 s hold.
      cousin.input = { x: 1, z: 0 };
      let furthest = 0;
      for (let t = 0; t < HOLD_MS; t += f.frameMs) {
        f.frame();
        const p = holder.body.translation();
        furthest = Math.max(furthest, Math.hypot(p.x - spot[0], p.z - spot[1]));
      }
      cousin.input = { ...NO_STICK };
      expect(furthest, `walk back ${walkBack}`).toBeGreaterThan(HOME_SLACK);
      f.run(4000);
      const p = holder.body.translation();
      const off = Math.hypot(p.x - spot[0], p.z - spot[1]);
      if (walkBack) {
        expect(off).toBeLessThan(ARRIVE_DIST + 0.05);
        expect(holder.autoRun.active).toBe(false);
        expect(p.y).toBeLessThan(DECK_TOP + 0.1);
      } else {
        expect(off).toBeGreaterThan(HOME_SLACK);
      }
      f.world.free();
    }
  });
});
