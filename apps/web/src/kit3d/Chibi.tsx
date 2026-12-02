/**
 * A Paper-Mario standee: one illustrated atlas texture on one camera-facing card, with a real contact
 * shadow on the ground, a paper flip when it turns around, and per-pose squash/bob/jitter in 3D.
 */
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { ChibiLook, ChibiPose } from "./look";
import { ATLAS_COLS, ATLAS_ROWS, bakeChibiAtlas, frameIndex, frameUv, lookKey } from "./chibi/atlas";
import { CELL_UNITS_H, CELL_UNITS_W, GROUND_Y, type FrameId } from "./chibi/drawChibi";
import { CAMERA_QUAT } from "./stage";
import { toTexture } from "./paintings";
import { fxAtlas } from "./fxAtlas";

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
    // Feet (GROUND_Y in cell units) sit on the group origin.
    g.translate(0, height / 2 - height * ((CELL_UNITS_H - GROUND_Y) / CELL_UNITS_H), 0);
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
  const shadowMat = useMemo(
    () => new THREE.MeshBasicMaterial({ map: fxAtlas().texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    [],
  );

  const root = useRef<THREE.Group>(null);
  const card = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const shadowRef = useRef<THREE.Mesh>(null);
  const flip = useRef(facingProp === 1 ? 0 : Math.PI);
  const lastFrame = useRef(-1);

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

    // Paper flip toward the target facing (~0.2s), shown as a horizontal squash through edge-on.
    const target = facing === 1 ? 0 : Math.PI;
    flip.current += (target - flip.current) * Math.min(1, dt * 16);
    const turn = Math.cos(flip.current);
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
    if (l) sqY *= l.stretch;
    m.position.set(jitter, bob, 0);
    m.scale.set(sx * (1 + (1 - sqY) * 0.6), sqY, 1);
    m.rotation.z = spin * Math.sign(sx);

    const frame = frameIndex(pickFrame(pose, t));
    if (frame !== lastFrame.current) {
      lastFrame.current = frame;
      const [u, v] = frameUv(frame);
      texture.offset.set(u, v);
    }
    const s = shadowRef.current;
    if (s) {
      const k = 1 - Math.min(0.6, bob * 0.35);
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
