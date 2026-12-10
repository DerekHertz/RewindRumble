/**
 * Every lobby chibi in ONE instanced draw call. Each player's baked pose atlas (look + stitched selfie) lives
 * in its own layer of a texture array; per instance we write the standee transform (billboard, paper flip,
 * squash, roll) and an (atlas cell, layer) attribute. A full room (8 roster + 20 guests) therefore costs one
 * call instead of 28, which keeps `/tv` inside the ≤ 40 draw-call budget.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { standeeMotion, standeeOffsetY, stepFlip, type StandeeMotion } from "../../kit3d/Chibi";
import { ATLAS_COLS, ATLAS_ROWS, frameUv } from "../../kit3d/chibi/atlas";
import { CELL_UNITS_H, CELL_UNITS_W } from "../../kit3d/chibi/drawChibi";
import { CAMERA_QUAT } from "../../kit3d/stage";
import type { AvatarRegistry } from "./LobbyChibi";
import { LayerSlots } from "./crowdSlots";
import { CHIBI_HEIGHT } from "./layout";

/** Atlas cell width (px) for TV chibis; every layer of the crowd texture array has the same size. */
export const CROWD_CELL_PX = 232;
const LAYER_W = CROWD_CELL_PX * ATLAS_COLS;
const LAYER_H = Math.round((CELL_UNITS_H * CROWD_CELL_PX) / CELL_UNITS_W) * ATLAS_ROWS;

const vertexShader = /* glsl */ `
attribute vec3 aFrame;
uniform vec2 uRepeat;
varying vec2 vUv;
varying float vLayer;
void main() {
  vUv = aFrame.xy + uv * uRepeat;
  vLayer = aFrame.z;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

// Same edge as MeshBasicMaterial { alphaTest: 0.5, alphaToCoverage: true } on the single-standee Chibi.
const fragmentShader = /* glsl */ `
uniform sampler2DArray uAtlas;
varying vec2 vUv;
varying float vLayer;
void main() {
  // Layers are uploaded straight from canvas (top row first), so flip V back.
  vec4 c = texture(uAtlas, vec3(vUv.x, 1.0 - vUv.y, vLayer));
  c.a = smoothstep(0.5, 0.5 + fwidth(c.a), c.a);
  if (c.a == 0.0) discard;
  gl_FragColor = c;
  #include <colorspace_fragment>
}
`;

function buildCrowd(capacity: number) {
  const atlas = new THREE.DataArrayTexture(null, LAYER_W, LAYER_H, capacity);
  atlas.format = THREE.RGBAFormat;
  atlas.type = THREE.UnsignedByteType;
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  atlas.generateMipmaps = true;
  atlas.anisotropy = 8;
  // Allocate storage only: layers are filled per player straight from their baked canvases.
  atlas.source.dataReady = false;
  atlas.needsUpdate = true;

  const height = CHIBI_HEIGHT;
  const width = height * (CELL_UNITS_W / CELL_UNITS_H);
  const geometry = new THREE.PlaneGeometry(width, height);
  // D-29: the soles (not the ankle line) sit just above the instance origin, flush on the planks (see `Chibi`).
  geometry.translate(0, standeeOffsetY(height), 0);
  const frames = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  frames.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aFrame", frames);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlas },
      uRepeat: { value: new THREE.Vector2(1 / ATLAS_COLS, 1 / ATLAS_ROWS) },
    },
    vertexShader,
    fragmentShader,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  });
  return { atlas, geometry, frames, material };
}

interface Uploaded {
  layer: number;
  canvas: HTMLCanvasElement;
}

export function ChibiCrowd({ registry, capacity }: { registry: AvatarRegistry; capacity: number }) {
  const gl = useThree((s) => s.gl);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const built = useMemo(() => buildCrowd(capacity), [capacity]);
  useEffect(
    () => () => {
      built.atlas.dispose();
      built.geometry.dispose();
      built.material.dispose();
    },
    [built],
  );
  // A new texture array (room outgrew its capacity) starts empty: every player re-uploads into it.
  // `built` is memoized on `capacity`, so the slot table resets with that array.
  const slots = useMemo(() => new LayerSlots(capacity), [capacity]);
  // The factory does not read `built`; the dependency is the signal to drop uploads for the old texture array.
  const uploaded = useMemo(() => new Map<string, Uploaded>(), [built]); // eslint-disable-line react-hooks/exhaustive-deps -- invalidation signal: a new crowd texture starts with no uploads

  const tmp = useMemo(
    () => ({
      motion: { x: 0, y: 0, sx: 1, sy: 1, rz: 0, frame: 0, bob: 0 } satisfies StandeeMotion,
      at: new THREE.Vector3(),
      card: new THREE.Matrix4(),
      local: new THREE.Matrix4(),
      localPos: new THREE.Vector3(),
      localQuat: new THREE.Quaternion(),
      localScale: new THREE.Vector3(),
      roll: new THREE.Euler(),
      one: new THREE.Vector3(1, 1, 1),
      dst: new THREE.Vector3(),
    }),
    [],
  );

  useFrame((state, dt) => {
    const im = mesh.current;
    if (!im) return;
    for (const id of slots.sweep((id) => registry.has(id))) uploaded.delete(id);

    const cap = im.instanceMatrix.count;
    const time = state.clock.elapsedTime;
    let i = 0;
    for (const a of registry.values()) {
      if (i >= cap) break;
      const anchor = a.anchor();
      if (!anchor || !a.atlas) continue;
      const layer = slots.claim(a.id);
      if (layer === null) continue;
      const have = uploaded.get(a.id);
      if (!have || have.canvas !== a.atlas || have.layer !== layer) {
        if (a.atlas.width !== LAYER_W || a.atlas.height !== LAYER_H) continue;
        const src = new THREE.Texture(a.atlas);
        gl.copyTextureToTexture(src, built.atlas, null, tmp.dst.set(0, 0, layer), 0, 0);
        uploaded.set(a.id, { layer, canvas: a.atlas });
      }

      const l = a.live;
      a.flip = stepFlip(a.flip, l.facing, dt);
      const mo = standeeMotion(l.pose, time + a.phase, a.flip, l.roll, l.stretch, false, tmp.motion);

      anchor.updateWorldMatrix(true, false);
      tmp.at.setFromMatrixPosition(anchor.matrixWorld);
      tmp.card.compose(tmp.at, CAMERA_QUAT, tmp.one);
      tmp.local.compose(tmp.localPos.set(mo.x, mo.y, 0), tmp.localQuat.setFromEuler(tmp.roll.set(0, 0, mo.rz)), tmp.localScale.set(mo.sx, mo.sy, 1));
      im.setMatrixAt(i, tmp.card.multiply(tmp.local));
      const [u, v] = frameUv(mo.frame);
      built.frames.setXYZ(i, u, v, layer);
      i += 1;
    }
    im.count = i;
    im.visible = i > 0;
    im.instanceMatrix.needsUpdate = true;
    built.frames.needsUpdate = true;
  });

  return <instancedMesh ref={mesh} args={[built.geometry, built.material, capacity]} frustumCulled={false} />;
}
