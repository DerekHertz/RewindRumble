import { CANNON, DRUM, RISE } from "../../kit3d/lobbyIslandColliders";
import { lobbySpawn, landing, orbit, trigger, type Playground } from "./LobbyPlayground";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import { CapsuleCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyPlayer } from "@rewind-rumble/protocol";
import { TOY_COLORS } from "@rewind-rumble/design-system";
import type { ChibiLive } from "../../kit3d/Chibi";
import { lookForAvatar } from "../../kit3d/look";
import { useOnce } from "../../lib/useOnce";
import { bakeChibiAtlas } from "../../kit3d/chibi/atlas";
import { useSelfieFace } from "../../kit3d/chibi/selfie";
import { CROWD_CELL_PX } from "./ChibiCrowd";
import { FALL_SUPPORT_Y, fallGravityScale, shouldPoof } from "../../lib/lobbyMath";
import { DECK_TOP } from "../../kit3d/Island";
import { CHIBI_GROUPS, groundGap, isGrounded, jumpResets, SUPPORT_BALL_RADIUS } from "../../kit3d/islandColliders";
import { AutoRun, steerVelocity } from "../../kit3d/sets/choreo";
import { brinkAhead, Footing, OFF_FEET, steerFrame } from "./footing";
import {
  CHIBI_CAPSULE,
  CHIBI_HEIGHT,
  CHIBI_RADIUS,
  CLOUD_BOUNCE,
  GROUND_RIGHT,
  JUMP_COOLDOWN_MS,
  JUMP_SPEED,
  onCloudTop,
  onJumpPad,
  overFlatQr,
  padLaunch,
  randomDeckPoint,
  RUN_SPEED,
  spawnPoint,
  spendJump,
  type Ledge,
  type Respawner,
} from "./layout";

/** What the mounted stage set changes about moving around (read every frame, so a swap needs no re-render). */
export interface StageRuntime {
  play?: Playground | undefined;
  /** The walkable foreground cloud. */
  ledge: Ledge;
  /** The lobby jump pad is up. */
  pad: boolean;
}

/** Capsule (`CHIBI_CAPSULE`), feet at the body origin. */
const CAPSULE: [number, number] = [...CHIBI_CAPSULE];
export { CHIBI_RADIUS };
const FEET = CAPSULE[0] + CAPSULE[1];
/** Minimum gap (px) a speech bubble keeps from the TV frame's edges. */
const BUBBLE_EDGE = 10;
/** The name badge's natural height above the feet (world units): just over the head. */
export const BADGE_Y = CHIBI_HEIGHT * 0.92;

export interface BadgeHandle {
  el: HTMLDivElement | null;
  w: number;
  h: number;
  off: { dx: number; dy: number };
}

export interface AvatarRuntime {
  id: string;
  name: string;
  body: () => RapierRigidBody | null;
  /** The body's rendered (interpolated) transform: where the batched standee is drawn. */
  anchor: () => THREE.Object3D | null;
  /** Borrowed world position of the interpolated body, refreshed on demand. */
  worldPosition: () => THREE.Vector3 | undefined;
  /** D-29: the name badge (laid out by `BadgeDeclutter`). */
  badge: BadgeHandle;
  /** Live pose, facing, roll and squash for the standee. */
  live: ChibiLive;
  /** Baked pose atlas (look + stitched selfie), replaced whenever either changes. */
  atlas: HTMLCanvasElement | null;
  /** Paper-flip angle (0 = facing right, π = left), eased by the crowd renderer. */
  flip: number;
  /** Animation phase offset so a crowd doesn't move in lockstep. */
  phase: number;
  /** World-space steering on the ground plane, |input| ≤ 1. */
  input: { x: number; z: number };
  /** Ground-plane heading of the last meaningful movement (unit vector). */
  heading: THREE.Vector3;
  /** Height of the surface under the chibi (for its contact shadow); null when over the void. */
  groundY: number | null;
  /** Distance from the feet to that surface. */
  air: number;
  jump(): void;
  /** Speech bubble; a `loud` one stays up even while labels are hidden (the QR snap). */
  bubble(text: string, ms?: number, loud?: boolean): void;
  /** Plays a timed pose (toot squat, yeet flail); `spin` is the airborne yeet tumble rate (rad/ms). */
  act(pose: "toot" | "yeet", ms: number, spin?: number): void;
  /** Squash-and-stretch hit reaction. */
  kick(strength?: number): void;
  /** Drop back in above the deck, holding on for a slow fall. */
  parachute(): void;
  /** D-22 reveal scatter: auto-run to a landing spot until arrival, a timeout or any manual move / jump. */
  autoRun: AutoRun;
  /** Teleport to (x, z) standing on the deck, still. */
  place(x: number, z: number): void;
  /** Solved flight: this velocity, steering off for `ms`. */
  fling(v: THREE.Vector3, ms: number): void;
  /** Carried (Act 4 rocket): no gravity or steering; the scene moves the body. */
  hold(on: boolean): void;
  held: boolean;
}

export type AvatarRegistry = Map<string, AvatarRuntime>;

/** One chibi's trip off the edge: leaving the deck → POOF! → landing back on it (ms). */
export interface FallSample {
  id: string;
  /** Last time standing on something → POOF! */
  airborneMs: number;
  /** Dropping under the deck line → POOF! (the snappy plummet). */
  plummetMs: number;
  /** POOF! → touching down on the deck again. */
  dropMs: number;
}

/** Scene-level effects a chibi (or loose prop) triggers when it falls off the island. */
/** The POOF! cloud blooms just under the deck rim (not down in the void, where the roster dock covers it). */
export const POOF_FX_Y = DECK_TOP - 0.2;

export interface FallFx {
  /** Comic cloud burst where the faller vanished. */
  poof(at: THREE.Vector3): void;
  /** Little dust puff where a respawned faller touched down. */
  land(at: THREE.Vector3): void;
  /** A chibi sprang off the jump pad or bounced on the cloud ledge: puff FX, boing and the surface's squash. */
  bounce(kind: "pad" | "cloud", at: THREE.Vector3): void;
  record(sample: FallSample): void;
}

const down = { x: 0, y: -1, z: 0 };
const noBrink = () => false;

export function LobbyChibi({
  player,
  index,
  registry,
  hideLabels,
  guardQr = false,
  fallFx,
  respawn,
  stage,
}: {
  player: LobbyPlayer;
  index: number;
  registry: AvatarRegistry;
  hideLabels: boolean;
  /** The QR is flying or lying flat: hide loud bubbles while they would cover it. */
  guardQr?: boolean;
  fallFx: FallFx;
  respawn: Respawner;
  stage: StageRuntime;
}) {
  const body = useRef<RapierRigidBody>(null);
  const anchor = useRef<THREE.Group>(null);
  const { world, rapier } = useRapier();
  const live = useRef<ChibiLive>({ pose: "idle", facing: 1, roll: 0, stretch: 1 });
  const lastJump = useRef(0);
  const airJumps = useRef(0);
  const parachuteUntil = useRef(0);
  const actUntil = useRef<{ pose: "toot" | "yeet"; from: number; until: number; spin: number } | null>(null);
  /** Steering stays off until then: a pad launch flies its solved arc untouched. */
  const launchUntil = useRef(0);
  /** Bounces since last standing anywhere but the cloud (each one is lower). */
  const cloudBounces = useRef(0);
  const squash = useRef({ v: 0, x: 0 });
  const toys = useRef({ chair: 0, spin: 0, turn: null as ReturnType<typeof orbit>, pressed: false });
  const prevVy = useRef(0);
  const gravityScale = useRef(1);
  /** Heavier while the player steers (a held stick shoves through a packed crowd); planted at a brink when shoved (issue #88). */
  const [footing] = useState(() => new Footing());
  /** Fall bookkeeping: last grounded time, when it dropped under the deck line, when it POOF!ed. */
  const fall = useRef({ groundedAt: 0, underAt: 0, poofAt: 0, airborneMs: 0, plummetMs: 0 });
  const [bubble, setBubble] = useState<{ text: string; key: number; loud: boolean } | null>(null);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bubbleEl = useRef<HTMLDivElement>(null);
  const bubbleAt = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const el = bubbleEl.current;
    const b = body.current;
    if (!el || !b) return;
    const p = b.translation();
    bubbleAt.set(p.x, p.y + CHIBI_HEIGHT * 1.08, p.z).project(camera);
    // D-28: a high yeet arc carries the chibi past the frame's edge; its bubble stays pinned inside the TV.
    const x = ((bubbleAt.x + 1) / 2) * size.width;
    const y = ((1 - bubbleAt.y) / 2) * size.height;
    const hw = el.offsetWidth / 2 + BUBBLE_EDGE;
    const hh = el.offsetHeight / 2 + BUBBLE_EDGE;
    const cx = Math.min(Math.max(x, hw), Math.max(hw, size.width - hw));
    const cy = Math.min(Math.max(y, hh), Math.max(hh, size.height - hh));
    el.style.translate = cx === x && cy === y ? "" : `${(cx - x).toFixed(1)}px ${(cy - y).toFixed(1)}px`;
    const covers = guardQr && overFlatQr((cx / size.width) * 2 - 1, 1 - (cy / size.height) * 2, size.width, size.height);
    el.style.visibility = covers ? "hidden" : "";
  });
  // Spawn once: a later re-order of the player list must not teleport anyone.
  const [spawn] = useState(() => (stage.play ? lobbySpawn(spawnPoint(index)) : spawnPoint(index)).toArray());
  // Stable identity matters: react-three-rapier re-syncs the body to its last rendered pose whenever a
  // RigidBody option changes, which would undo a POOF! respawn teleport on the next re-render.
  const memberId = player.memberId;
  const userData = useMemo(() => ({ memberId }), [memberId]);

  const { avatar } = player;
  const { bodyColor, hat, skinTone, hairStyle, hairColor } = avatar;
  const look = useMemo(
    () => lookForAvatar({ bodyColor, hat, skinTone, hairStyle, hairColor }, memberId),
    [bodyColor, hat, skinTone, hairStyle, hairColor, memberId],
  );
  const selfie = useSelfieFace(avatar.selfieUrl, avatar.cropCenter);
  const atlas = useMemo(() => bakeChibiAtlas(look, CROWD_CELL_PX, false, selfie), [look, selfie]);

  const ray = useMemo(() => new rapier.Ray({ x: 0, y: 0, z: 0 }, down), [rapier]);
  const ball = useMemo(() => new rapier.Ball(SUPPORT_BALL_RADIUS), [rapier]);
  /** The deck or top straight under the centre (skins left out): the shadow's height and master's ground rules. */
  const castDown = (b: RapierRigidBody, max: number) => groundGap(world, ray, b, max);

  // Keyed by memberId in LobbyScene, so this mount is one avatar. Rebuilding the object when
  // `index` or the Rapier handles change would resync the body and undo a POOF! respawn.
  // The name is written on every render below.
  const worldPosition = useMemo(() => new THREE.Vector3(), []);
  const runtime = useOnce<AvatarRuntime>(() => ({
      id: player.memberId,
      name: player.name,
      body: () => body.current,
      anchor: () => anchor.current,
      worldPosition: () => anchor.current?.getWorldPosition(worldPosition),
      badge: { el: null, w: 0, h: 0, off: { dx: 0, dy: 0 } },
      live: live.current,
      atlas: null,
      flip: 0,
      phase: index * 0.7,
      input: { x: 0, z: 0 },
      heading: GROUND_RIGHT.clone(),
      groundY: null,
      air: 0,
      jump: () => {
        const b = body.current;
        const now = performance.now();
        if (!b || now - lastJump.current < JUMP_COOLDOWN_MS) return;
        // Ground under the feet (master's ray reach, or a rim) resets the air budget; one double-jump allowed.
        const spent = spendJump(airJumps.current, jumpResets(world, ray, ball, b));
        if (spent === null) return;
        airJumps.current = spent;
        lastJump.current = now;
        footing.drive();
        const v = b.linvel();
        const tangent = stage.play && toys.current.turn;
        b.setLinvel({ x: v.x + (tangent?.x ?? 0) * 0.5, y: JUMP_SPEED, z: v.z + (tangent?.z ?? 0) * 0.5 }, true);
        toys.current.turn = null;
        squash.current.v += 3;
      },
      bubble: (text, ms = 1500, loud = false) => {
        if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
        setBubble({ text, key: performance.now(), loud });
        bubbleTimer.current = setTimeout(() => setBubble(null), ms);
      },
      act: (pose, ms, spin = 0.011) => {
        const now = performance.now();
        actUntil.current = { pose, from: now, until: now + ms, spin };
      },
      kick: (strength = 1) => {
        squash.current.v -= 4 * strength;
      },
      parachute: () => {
        const b = body.current;
        if (!b) return;
        runtime.autoRun.stop();
        b.setTranslation(randomDeckPoint(8), true);
        b.setLinvel({ x: 0, y: -1, z: 0 }, true);
        b.setLinearDamping(5);
        parachuteUntil.current = performance.now() + 2200;
      },
      autoRun: new AutoRun(),
      place: (x, z) => {
        const b = body.current;
        if (!b) return;
        b.setTranslation({ x, y: DECK_TOP + 0.05, z }, true);
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      },
      fling: (v, ms) => {
        const b = body.current;
        if (!b) return;
        b.setLinvel(v, true);
        // The landing checks read last frame's fall speed: a fling (the peel let-go) lands before the next frame
        // under load, so the speed it was flung at is the one that frame must see, not a stale reading.
        prevVy.current = v.y;
        launchUntil.current = performance.now() + ms;
        lastJump.current = performance.now();
        airJumps.current = 1;
        squash.current.v += 4;
      },
      held: false,
      hold: (on) => {
        const b = body.current;
        runtime.held = on;
        if (!b) return;
        b.setGravityScale(on ? 0 : 1, true);
        gravityScale.current = on ? 0 : 1;
        if (on) b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      },
  }));
  runtime.name = player.name;
  // Layout effect: the crowd picks up a new look/selfie on the very next frame.
  useLayoutEffect(() => {
    runtime.atlas = atlas;
  }, [runtime, atlas]);

  useEffect(() => {
    registry.set(player.memberId, runtime);
    return () => {
      if (registry.get(player.memberId) === runtime) registry.delete(player.memberId);
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    };
  }, [registry, player.memberId, runtime]);

  // New hat → hop so everyone notices the swap.
  const firstHat = useRef(true);
  useEffect(() => {
    if (firstHat.current) {
      firstHat.current = false;
      return;
    }
    runtime.kick(1.2);
    runtime.bubble("🎩 New hat!", 1100);
  }, [avatar.hat, runtime]);

  useFrame((_, delta) => {
    const b = body.current;
    if (!b) return;
    const dt = Math.min(delta, 1 / 20);
    const now = performance.now();
    const p = b.translation();
    const v = b.linvel();

    if (runtime.held) {
      // Riding the Act 4 rocket: the scene carries the body; just hang on, at ordinary weight.
      footing.update(b, OFF_FEET, dt, noBrink);
      live.current.pose = "cling";
      live.current.roll = 0;
      return;
    }
    const parachuting = parachuteUntil.current > 0;
    const f = fall.current;
    if (shouldPoof(p.y)) {
      // Off the edge: comic POOF! at the rim where they vanished, then drop straight back in above the open deck.
      fallFx.poof(new THREE.Vector3(p.x, POOF_FX_Y, p.z));
      f.poofAt = now;
      f.airborneMs = now - (f.groundedAt || now);
      f.plummetMs = now - (f.underAt || now);
      f.underAt = 0;
      b.setTranslation(respawn(b, CHIBI_RADIUS), true);
      b.setLinvel({ x: 0, y: -1, z: 0 }, true);
      b.setGravityScale(1, true);
      gravityScale.current = 1;
      b.setLinearDamping(0.3);
      parachuteUntil.current = 0;
      runtime.input.x = 0;
      runtime.input.z = 0;
      runtime.autoRun.stop();
      runtime.bubble("💫 Boing!", 1300);
      return;
    }
    // Snappy cartoon plummet once they leave the deck (never while parachuting in).
    const scale = parachuting ? 1 : fallGravityScale(p.y, v.y);
    if (scale !== gravityScale.current) {
      gravityScale.current = scale;
      b.setGravityScale(scale, true);
    }
    const overVoid = p.y < FALL_SUPPORT_Y;
    if (overVoid && !f.underAt) f.underAt = now;
    if (parachuting && now > parachuteUntil.current) {
      parachuteUntil.current = 0;
      b.setLinearDamping(0.3);
    }

    const gap = castDown(b, 40);
    runtime.groundY = gap === null ? null : p.y - gap;
    runtime.air = gap ?? 40;
    const grounded = isGrounded(world, ball, b, gap);

    // Steering: ease horizontal velocity toward the stick; let knockbacks coast when idle. With the stick idle,
    // a reveal auto-run steers instead (and hops when a cushion or a pile of cousins is in the way).
    const busy = runtime.autoRun.active || now < launchUntil.current || parachuting || (actUntil.current !== null && now < actUntil.current.until);
    const { x: ix, z: iz } = steerFrame(footing, b, b.collider(0), {
      input: runtime.input,
      autoRun: runtime.autoRun,
      at: [p.x, p.z],
      vy: v.y,
      now,
      grounded,
      overVoid,
      busy,
      launching: now < launchUntil.current,
      // Physics catches up on up to 0.5 s per frame (`@react-three/rapier`): the brink look covers all of it.
      dt: Math.min(delta, 0.5),
      voidAhead: (dx, dz, ahead) => brinkAhead(world, ray, b, dx, dz, ahead),
      jump: () => runtime.jump(),
    });
    // No air control once under the deck line: steering into the island wall (or a prop pinned against it)
    // would wedge the faller there with friction instead of letting it plummet.
    if (Math.hypot(ix, iz) > 0.05 && !overVoid && now >= launchUntil.current) {
      // Fresh read, not `v`: the stuck hop above may have just set this frame's take-off `vy`.
      b.setLinvel(steerVelocity(b.linvel(), { x: ix, z: iz }, RUN_SPEED, Math.min(1, dt * 9)), true);
    }

    if (grounded) {
      f.groundedAt = now;
      if (!onCloudTop(p, stage.ledge)) cloudBounces.current = 0;
      if (f.poofAt) {
        fallFx.land(new THREE.Vector3(p.x, p.y + 0.35, p.z));
        fallFx.record({ id: runtime.id, airborneMs: Math.round(f.airborneMs), plummetMs: Math.round(f.plummetMs), dropMs: Math.round(now - f.poofAt) });
        f.poofAt = 0;
      }
    }

    const play = stage.play;
    const toy = toys.current;
    const last = toy.turn;
    const pressed = toy.pressed;
    toy.pressed = false;
    toy.turn = null;
    if (play && grounded && now >= launchUntil.current && v.y < 1) {
      const h = p.y - DECK_TOP;
      const lift = landing(p.x - play.room[0], p.z - play.room[1], h - RISE, prevVy.current, toy.chair - now);
      if (Math.abs(h) < 0.16 && Math.hypot(p.x - play.room[0] - DRUM.x, p.z - play.room[1] - DRUM.z) < DRUM.r) {
        b.setLinvel({ x: -3.6, y: 10, z: -2.25 }, true);
        launchUntil.current = now + 720;
        runtime.bubble("🥁 BOING!");
        play.sound("boing");
        play.spawn("stars", p.x, p.y, p.z);
      } else if (lift) {
        const chair = lift === 10.5;
        if (chair) toy.chair = now + 1200;

        b.setLinvel({ x: chair ? 5.5 : v.x, y: lift, z: v.z }, true);
        launchUntil.current = now + 160;
        runtime.bubble(chair ? "🛋️ RECLINED!" : "🛋️ BOING!");
        play.sound("boing");
        play.spawn("stars", p.x, p.y, p.z);
      } else if (Math.abs(h) < 0.16) {
        toy.turn = orbit(p.x, p.z);
        if (toy.turn) {
          const velocity = b.linvel();
          const moving = Math.hypot(ix, iz) > 0.05;
          b.setLinvel(
            { x: toy.turn.x + (moving ? velocity.x - (last?.x ?? 0) : 0), y: velocity.y, z: toy.turn.z + (moving ? velocity.z - (last?.z ?? 0) : 0) },
            true,
          );
          if (now >= toy.spin) {
            runtime.bubble("🎧 SPINNING!");
            toy.spin = now + 4000;
          }
        }
        toy.pressed = trigger(p.x, p.z, Infinity);
        if (!pressed && trigger(p.x, p.z, now - play.fired)) {
          play.fired = now;
          runtime.bubble("🎉 BOOM!");
          play.sound("pop");
          play.sound("boing");
          play.spawn("confetti", CANNON.x + 0.45, 1.8, CANNON.z + 0.4);
        }
      }
    }
    // Jump pad and cloud ledge retain their solved arcs.
    if (grounded && now >= launchUntil.current) {
      if (stage.pad && onJumpPad(p)) {
        const launch = padLaunch(new THREE.Vector3(p.x, p.y, p.z));
        b.setLinvel(launch.v, true);
        launchUntil.current = now + launch.flightMs;
        lastJump.current = now;
        airJumps.current = 1;
        squash.current.v += 5;
        runtime.bubble("🚀 BOING!", 1100);
        fallFx.bounce("pad", new THREE.Vector3(p.x, p.y, p.z));
      } else if (onCloudTop(p, stage.ledge) && prevVy.current < -2.5) {
        // Soft landing: the cloud eats most of the run-up, so a bounce goes up, not off the far side. The first
        // bounce is the big one; each repeat dies down until the chibi settles on the crown.
        const vy = CLOUD_BOUNCE * Math.pow(0.55, cloudBounces.current++);
        if (vy > 3.5) {
          b.setLinvel({ x: v.x * 0.12, y: vy, z: v.z * 0.12 }, true);
          launchUntil.current = now + 90;
          airJumps.current = 0;
          squash.current.v -= 3;
          fallFx.bounce("cloud", new THREE.Vector3(p.x, p.y, p.z));
        }
      }
    }

    const speed = Math.hypot(v.x, v.z);
    if (speed > 0.6) runtime.heading.set(v.x / speed, 0, v.z / speed);
    const screenX = v.x * GROUND_RIGHT.x + v.z * GROUND_RIGHT.z;
    const l = live.current;
    if (Math.abs(screenX) > 0.5) l.facing = screenX > 0 ? 1 : -1;

    // Landing squash, take-off stretch (critically-damped spring around 1).
    const sq = squash.current;
    if (grounded && prevVy.current < -6) sq.v -= Math.min(5, -prevVy.current * 0.35);
    prevVy.current = v.y;
    sq.v += (-160 * sq.x - 12 * sq.v) * dt;
    sq.x += sq.v * dt;
    l.stretch = THREE.MathUtils.clamp(1 + sq.x + (grounded ? 0 : THREE.MathUtils.clamp(v.y * 0.006, -0.05, 0.06)), 0.72, 1.25);

    const act = actUntil.current && now < actUntil.current.until ? actUntil.current.pose : null;
    l.roll = 0;
    if (parachuting) l.pose = "cling";
    else if (act === "yeet" && !grounded) {
      // Head-over-heels tumble while airborne.
      l.pose = "yeet";
      l.roll = -l.facing * (0.5 + (now - actUntil.current!.from) * actUntil.current!.spin);
    } else if (act === "toot") l.pose = "toot";
    else if (!grounded && runtime.air > 0.35) l.pose = "jump";
    else if (speed > 0.8) l.pose = "run";
    else l.pose = "idle";
  });

  const color = TOY_COLORS[avatar.bodyColor];
  // D-29: hand the badge to the declutter pass; a ResizeObserver keeps its size (web fonts, renames) without reads.
  const badgeRef = useCallback(
    (el: HTMLDivElement | null) => {
      const h = runtime.badge;
      h.el = el;
      h.off = { dx: 0, dy: 0 };
      h.w = 0;
      h.h = 0;
      if (!el || typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(([e]) => {
        const box = e?.borderBoxSize?.[0];
        h.w = box ? box.inlineSize : el.offsetWidth;
        h.h = box ? box.blockSize : el.offsetHeight;
      });
      ro.observe(el);
      return () => {
        ro.disconnect();
        if (h.el === el) h.el = null;
      };
    },
    [runtime],
  );

  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={spawn}
      enabledRotations={[false, false, false]}
      linearDamping={0.3}
      ccd
      userData={userData}
    >
      <CapsuleCollider args={CAPSULE} position={[0, FEET, 0]} friction={0.7} restitution={0.1} collisionGroups={CHIBI_GROUPS} />
      <group ref={anchor} />
      {!hideLabels && (
        <Html center position={[0, BADGE_Y, 0]} zIndexRange={[12, 0]} style={{ pointerEvents: "none" }}>
          <div ref={badgeRef} className="rr-tv-badge" style={{ borderColor: color.shadow }} data-chibi={player.memberId} data-selfie={selfie ? "stitched" : "drawn"}>
            {player.name}
          </div>
        </Html>
      )}
      {bubble && (!hideLabels || bubble.loud) && (
        <Html center position={[0, CHIBI_HEIGHT * 1.08, 0]} zIndexRange={[13, 0]} style={{ pointerEvents: "none" }}>
          <div className="rr-tv-bubble" key={bubble.key} ref={bubbleEl}>
            {bubble.text}
          </div>
        </Html>
      )}
    </RigidBody>
  );
}
