/**
 * A Paper-Mario standee: one illustrated atlas texture on one camera-facing card, with a real contact
 * shadow on the ground, a paper flip when it turns around, and per-pose squash/bob/jitter in 3D.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { ChibiLook, ChibiPose } from "./look";
import { ATLAS_COLS, ATLAS_ROWS, bakeChibiAtlas, frameIndex, frameUv, lookKey } from "./chibi/atlas";
import { CELL_UNITS_H, CELL_UNITS_W, standeeCenterY, type FrameId } from "./chibi/drawChibi";
import { CAMERA_QUAT, UP } from "./stage";
import { toTexture } from "./paintings";
import { fxAtlas } from "./fxAtlas";

/**
 * How far (world Y) a standing chibi's soles sit above its feet origin: just over the highest floor decal (the lobby
 * rug lies 0.012 above the planks), so no floor paint ever clips the shoes and they never visibly float.
 */
export const SOLE_CLEARANCE = 0.015;

/**
 * Local Y of a `height`-tall standee quad's centre under a camera-facing card: the soles land `SOLE_CLEARANCE` above
 * the origin (the card leans back with the camera, so a local offset rises by `UP.y` of it in world Y).
 */
export function standeeOffsetY(height: number): number {
  return standeeCenterY(height) + SOLE_CLEARANCE / UP.y;
}

/** Per-frame overrides for physics-driven chibis (read every frame, so no React re-render is needed). */
export interface ChibiLive {
  pose: ChibiPose;
  facing: 1 | -1;
  /** Screen-plane roll in radians. */
  roll: number;
  /** Vertical squash/stretch (1 = rest). */
  stretch: number;
}

export interface ChibiProps {
  look: ChibiLook;
  pose: ChibiPose;
  /** Cropped selfie (see `cropSelfie`) stitched onto the face; null draws the illustrated face. */
  selfie?: CanvasImageSource | null;
  /** When set, pose/facing/roll come from here every frame instead of the props. */
  live?: MutableRefObject<ChibiLive>;
  /** 1 = facing right on screen, −1 = facing left. Changing it plays the paper flip. */
  facing?: 1 | -1;
  position: [number, number, number];
  /** World height of the whole cell (the figure is ~92% of it). */
  height?: number;
  /** Swap in the pose's signature face (toot → mischievous, yeet → shocked). */
  autoFace?: boolean;
  /** Roll in radians (screen plane), e.g. a flying yeet. */
  roll?: number;
  shadow?: boolean;
  /** Animation phase offset so a crowd doesn't move in lockstep. */
  phase?: number;
  /** Jump/run travel in the studio; off in the diorama where poses are staged. */
  travel?: boolean;
  cellPx?: number;
  /** Tap/click on the standee itself (e.g. paper-flip it in the studio). */
  onTap?: () => void;
}

const RUN_FRAMES: FrameId[] = ["run0", "run1", "run2", "run3"];

function pickFrame(pose: ChibiPose, t: number): FrameId {
  switch (pose) {
    case "idle":
      return t % 3.4 > 3.25 ? "blink" : "idle";
    case "run":
      return RUN_FRAMES[Math.floor(t * 10) % 4]!;
    case "jump":
      return "jump";
    case "toot":
      return Math.floor(t * 7) % 2 === 0 ? "toot0" : "toot1";
    case "yeet":
      return "yeet";
    case "cling":
      return Math.floor(t * 2.6) % 2 === 0 ? "cling0" : "cling1";
  }
}

/** Per-frame card transform of a standee (card-local), shared by `Chibi` and the lobby's batched crowd. */
export interface StandeeMotion {
  /** Card-local offset (jitter, bob). */
  x: number;
  y: number;
  /** Card scale: x carries the paper flip, y the squash/stretch. */
  sx: number;
  sy: number;
  /** Screen-plane roll. */
  rz: number;
  /** Atlas frame index. */
  frame: number;
  /** Hop height (shrinks the contact shadow). */
  bob: number;
}

/**
 * Pose animation for one standee at time `t`. `flip` is the paper-flip angle (0 = facing right, π = left),
 * eased by `stepFlip`; `stretch` is the live squash multiplier. Writes into `out` (no per-frame garbage).
 */
export function standeeMotion(pose: ChibiPose, t: number, flip: number, roll: number, stretch: number, travel: boolean, out: StandeeMotion): StandeeMotion {
  const turn = Math.cos(flip);
  const sx = Math.sign(turn || 1) * Math.max(0.06, Math.abs(turn));
  let bob = 0;
  let sqY = 1;
  let jitter = 0;
  let spin = roll;
  switch (pose) {
    case "idle":
      sqY = 1 + Math.sin(t * 2.4) * 0.018;
      break;
    case "run":
      bob = Math.abs(Math.sin(t * Math.PI * 5)) * 0.12;
      sqY = 1 + Math.sin(t * Math.PI * 10) * 0.025;
      break;
    case "jump": {
      if (travel) {
        const cycle = (t % 1.3) / 1.3;
        const air = cycle < 0.78 ? Math.sin((cycle / 0.78) * Math.PI) : 0;
        bob = air * 1.5;
        sqY = cycle >= 0.78 ? 1 - Math.sin(((cycle - 0.78) / 0.22) * Math.PI) * 0.16 : 1 + air * 0.05;
      }
      break;
    }
    case "toot":
      jitter = Math.sin(t * 61) * 0.03;
      sqY = 1 - Math.abs(Math.sin(t * 7 * Math.PI)) * 0.04;
      break;
    case "yeet":
      spin = roll + Math.sin(t * 3.1) * 0.08;
      bob = Math.sin(t * 2.2) * 0.12;
      break;
    case "cling":
      spin = roll + Math.sin(t * 1.7) * 0.05;
      break;
  }
  sqY *= stretch;
  out.x = jitter;
  out.y = bob;
  out.sx = sx * (1 + (1 - sqY) * 0.6);
  out.sy = sqY;
  out.rz = spin * Math.sign(sx);
  out.frame = frameIndex(pickFrame(pose, t));
  out.bob = bob;
  return out;
}

/** Eases the paper-flip angle toward `facing` (~0.2s), shown as a horizontal squash through edge-on. */
export function stepFlip(flip: number, facing: 1 | -1, dt: number): number {
  const target = facing === 1 ? 0 : Math.PI;
  return flip + (target - flip) * Math.min(1, dt * 16);
}

export function Chibi({
  look,
  pose: poseProp,
  selfie = null,
  live,
  facing: facingProp = 1,
  position,
  height = 3.6,
  autoFace = false,
  roll: rollProp = 0,
  shadow = true,
  phase = 0,
  travel = false,
  cellPx = 300,
  onTap,
}: ChibiProps) {
  const key = lookKey(look);
  const texture = useMemo(() => {
    const tex = toTexture(bakeChibiAtlas(look, cellPx, autoFace, selfie));
    tex.repeat.set(1 / ATLAS_COLS, 1 / ATLAS_ROWS);
    return tex;
    // `key` captures every field of `look`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, cellPx, autoFace, selfie]);
  useEffect(() => () => texture.dispose(), [texture]);

  const width = height * (CELL_UNITS_W / CELL_UNITS_H);
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(width, height);
    // D-29: the soles (not the ankle line) sit just above the instance origin, flush on the planks.
    g.translate(0, standeeOffsetY(height), 0);
    return g;
  }, [width, height]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const material = useMemo(
    () => new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }),
    [texture],
  );
  useEffect(() => () => material.dispose(), [material]);

  const shadowGeo = useMemo(() => {
    const atlas = fxAtlas();
    const g = new THREE.PlaneGeometry(width * 0.62, width * 0.3);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    const [u0, v0, u1, v1] = atlas.cells.shadow.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    g.rotateX(-Math.PI / 2);
    return g;
  }, [width]);
  useEffect(() => () => shadowGeo.dispose(), [shadowGeo]);
  const shadowMat = useMemo(
    () => new THREE.MeshBasicMaterial({ map: fxAtlas().texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    [],
  );
  useEffect(() => () => shadowMat.dispose(), [shadowMat]);

  const root = useRef<THREE.Group>(null);
  const card = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const shadowRef = useRef<THREE.Mesh>(null);
  const flip = useRef(facingProp === 1 ? 0 : Math.PI);
  const lastFrame = useRef(-1);
  const motion = useMemo<StandeeMotion>(() => ({ x: 0, y: 0, sx: 1, sy: 1, rz: 0, frame: 0, bob: 0 }), []);
  // A rebaked atlas (new look or selfie) starts at UV (0, 0): force the next frame to re-apply the pose UV.
  // Layout effect: runs at commit, before the next r3f frame can draw the new texture with a stale offset.
  useLayoutEffect(() => {
    lastFrame.current = -1;
  }, [texture]);

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime + phase;
    const c = card.current;
    const m = mesh.current;
    if (!c || !m) return;
    c.quaternion.copy(CAMERA_QUAT);
    const l = live?.current;
    const pose = l ? l.pose : poseProp;
    const facing = l ? l.facing : facingProp;
    const roll = l ? l.roll : rollProp;

    flip.current = stepFlip(flip.current, facing, dt);
    const mo = standeeMotion(pose, t, flip.current, roll, l ? l.stretch : 1, travel, motion);
    m.position.set(mo.x, mo.y, 0);
    m.scale.set(mo.sx, mo.sy, 1);
    m.rotation.z = mo.rz;

    if (mo.frame !== lastFrame.current) {
      lastFrame.current = mo.frame;
      const [u, v] = frameUv(mo.frame);
      texture.offset.set(u, v);
    }
    const s = shadowRef.current;
    if (s) {
      const k = 1 - Math.min(0.6, mo.bob * 0.35);
      s.scale.set(k, 1, k);
    }
  });

  return (
    <group ref={root} position={position}>
      {shadow ? <mesh ref={shadowRef} geometry={shadowGeo} material={shadowMat} position={[0, 0.02, 0]} renderOrder={1} /> : null}
      <group ref={card}>
        <mesh
          ref={mesh}
          geometry={geometry}
          material={material}
          onPointerDown={
            onTap
              ? (e) => {
                  e.stopPropagation();
                  onTap();
                }
              : undefined
          }
        />
      </group>
    </group>
  );
}
