/**
 * The bouncy jump pad on the island's back-right corner: a honey-oak drum with a coral spring band and a
 * domed sunbeam cushion ringed in cream. Toon body + ink hull (2 draw calls); the cushion squashes and
 * springs back whenever `pulse.at` is bumped (a chibi launching off it).
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { CREAM } from "./look";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";

export function jumpPadGeometry(r: number, height: number) {
  const drum = part(new THREE.CylinderGeometry(r, r * 1.06, height * 0.6, 16), "#B8742F", [0, height * 0.3, 0]);
  const band = part(new THREE.CylinderGeometry(r * 0.72, r * 0.72, height * 0.35, 16, 1, true), "#E5A343", [0, height * 0.75, 0]);
  const dome = new THREE.SphereGeometry(r * 0.9, 16, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.scale(1, 0.28, 1);
  const cushion = part(dome, TOY_RAMPS.sunbeam[500], [0, height * 0.9 + 0.48, 0]);
  const ring = part(new THREE.TorusGeometry(r * 0.52, 0.06, 4, 16), CREAM, [0, height * 0.9 + 0.48 + r * 0.2, 0], [Math.PI / 2, 0, 0]);
  const path = new THREE.CatmullRomCurve3(
    Array.from({ length: 65 }, (_, i) => new THREE.Vector3(r * 0.73 * Math.cos(i * 0.31), 0.13 + i * 0.008, r * 0.73 * Math.sin(i * 0.31))),
  );
  const coil = part(new THREE.TubeGeometry(path, 56, 0.072, 5), "#70C8EE", [0, 0, 0]);
  return { body: merge([drum, band, cushion, ring, coil]), hull: hullGeometry(merge([drum, cushion, coil])) };
}

export function JumpPad({ position, r, height, pulse }: { position: readonly [number, number, number]; r: number; height: number; pulse: { at: number } }) {
  const built = useMemo(() => jumpPadGeometry(r, height), [r, height]);
  const mats = useMemo(() => ({ toon: makeToonMaterial(), ink: makeOutlineMaterial(2.4) }), []);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      mats.toon.dispose();
      mats.ink.dispose();
    },
    [built, mats],
  );
  const ref = useRef<THREE.Group>(null);
  useFrame(() => {
    const g = ref.current;
    if (!g) return;
    const since = (performance.now() - pulse.at) / 1000;
    const squash = since < 1 ? Math.exp(-since * 6) * Math.cos(since * 26) * 0.35 : 0;
    g.scale.set(1 + squash * 0.3, 1 - squash, 1 + squash * 0.3);
  });
  return (
    <group ref={ref} position={[position[0], position[1], position[2]]}>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
    </group>
  );
}
