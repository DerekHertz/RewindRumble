/**
 * Kickable toys for the act sets (rubber stamp, eraser, film reel, beanbag), authored around each body's
 * centre like `kit3d/props.ts`, plus each set's `ToySet` (physics + art, ≤ 8 bodies → 2 draw calls).
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { INK } from "../look";
import { beachBall, cushion, giftBox, type LooseProp, type ToyArt, type ToySet } from "../props";
import { part } from "../toon";
import { rn } from "./choreo";

type Parts = ReturnType<ToyArt>;

function rubberStamp(): Parts {
  const pad = part(new RoundedBoxGeometry(0.8, 0.22, 0.6, 1, 0.06), INK, [0, -0.2, 0]);
  const base = part(new RoundedBoxGeometry(0.72, 0.18, 0.52, 1, 0.05), "#8A5A3B", [0, -0.02, 0]);
  const handle = part(new THREE.CylinderGeometry(0.16, 0.2, 0.32, 8), "#E4473C", [0, 0.2, 0]);
  const knob = part(new THREE.SphereGeometry(0.22, 8, 6), "#E4473C", [0, 0.42, 0]);
  return { body: [pad, base, handle, knob], outlined: [pad, base, handle, knob] };
}

function eraser(): Parts {
  const pink = part(new RoundedBoxGeometry(0.9, 0.36, 0.5, 1, 0.08), TOY_RAMPS.berry[300], [0.16, 0, 0]);
  const blue = part(new RoundedBoxGeometry(0.4, 0.37, 0.51, 1, 0.08), TOY_RAMPS.sky[300], [-0.46, 0, 0]);
  return { body: [pink, blue], outlined: [pink, blue] };
}

function filmReel(): Parts {
  const disc = part(new THREE.CylinderGeometry(0.62, 0.62, 0.16, 14), "#3A3550", [0, 0, 0]);
  const parts = [disc];
  const hole = new THREE.CylinderGeometry(0.13, 0.13, 0.18, 6);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    parts.push(part(hole.clone(), "#9AA1AD", [Math.cos(a) * 0.36, 0, Math.sin(a) * 0.36]));
  }
  parts.push(part(new THREE.CylinderGeometry(0.1, 0.1, 0.2, 6), "#E8B84A", [0, 0, 0]));
  return { body: parts, outlined: [disc] };
}

function beanbag(): Parts {
  const sack = new THREE.SphereGeometry(0.7, 10, 7);
  sack.scale(1, 0.62, 1);
  const g = part(sack, TOY_RAMPS.berry[300], [0, 0, 0]);
  const dent = new THREE.SphereGeometry(0.38, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  dent.scale(1, 0.3, 1);
  const top = part(dent, TOY_RAMPS.berry[200], [0, 0.36, 0]);
  return { body: [g, top], outlined: [g] };
}

const toy = (name: string, r: number, n: number, y: number, collider: LooseProp["collider"], mass: number, restitution: number, friction = 0.6): LooseProp => {
  const [x, z] = rn(r, n);
  return { name, at: [x, z], y, collider, mass, restitution, friction };
};

const STAMP = (r: number, n: number) => toy("rubber stamp", r, n, 0.32, { kind: "cuboid", half: [0.4, 0.3, 0.3] }, 0.25, 0.92, 0.5);
const ERASER = (r: number, n: number) => toy("eraser", r, n, 0.18, { kind: "cuboid", half: [0.66, 0.18, 0.25] }, 0.2, 0.55);
const REEL = (r: number, n: number) => toy("film reel", r, n, 0.1, { kind: "cylinder", halfHeight: 0.08, radius: 0.62 }, 0.2, 0.45);
const BEANBAG = (r: number, n: number) => toy("pink beanbag", r, n, 0.44, { kind: "ball", radius: 0.6 }, 0.3, 0.5, 0.8);
const BALL = (r: number, n: number) => toy("beach ball", r, n, 0.68, { kind: "ball", radius: 0.68 }, 0.14, 0.78, 0.5);
const CUSHION = (name: string, r: number, n: number) => toy(name, r, n, 0.22, { kind: "cuboid", half: [0.55, 0.2, 0.55] }, 0.25, 0.35, 0.7);
const GIFT = (r: number, n: number) => toy("gift box", r, n, 0.38, { kind: "cuboid", half: [0.44, 0.38, 0.44] }, 0.3, 0.3, 0.7);

// #96: answer-round toys wait on the open strip screen-right of the answer rugs, never on one.
export const ACT1_TOYS: ToySet = { props: [STAMP(4.3, 1.4), ERASER(4.5, -1.2)], art: [rubberStamp, eraser] };
// The film reel lies flat (its collider is a Y-axis cylinder), so a kick sends it skating across the lawn.
export const ACT2_TOYS: ToySet = { props: [REEL(4.45, 0.4)], art: [filmReel] };
export const ACT3_TOYS: ToySet = {
  props: [CUSHION("coral cushion", 4.5, 1.3), CUSHION("mint cushion", 4.55, -1.1)],
  art: [() => cushion(TOY_RAMPS.coral[300], TOY_RAMPS.coral[600]), () => cushion(TOY_RAMPS.mint[300], TOY_RAMPS.mint[600])],
};
export const ACT4_TOYS: ToySet = { props: [BALL(2.2, 1.0)], art: [beachBall] };
export const ACT5_TOYS: ToySet = { props: [BEANBAG(4.45, 0.6)], art: [beanbag] };
export const FINALE_TOYS: ToySet = { props: [GIFT(2.3, 0.6), BALL(-4.8, 6.4)], art: [giftBox, beachBall] };
