/** Round floating wooden stage for the chibi studio and the /submit maker preview. */
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";
import { paintDeck, paintRug, toTexture } from "./paintings";

/** Round floating wooden stage (grass skirt, soil, honey-oak deck, lavender rug); `scale` shrinks it whole. */
export function Platform({ position, scale = 1, rug = true }: { position: THREE.Vector3 | [number, number, number]; scale?: number; rug?: boolean }) {
  const built = useMemo(() => {
    const parts = [
      part(new THREE.CylinderGeometry(7.6, 7.4, 0.8, 40), "#4CC765", [0, -0.4, 0]),
      part(new THREE.CylinderGeometry(7.3, 6.4, 1.3, 40), "#8E5B3A", [0, -1.45, 0]),
      part(new THREE.CylinderGeometry(6.9, 6.9, 0.25, 40), "#B8742F", [0, 0.12, 0]),
    ];
    const bump = new THREE.SphereGeometry(0.36, 7, 2, 0, Math.PI * 2, 0, Math.PI / 2);
    bump.scale(1, 0.55, 1);
    const lip: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2;
      lip.push(part(bump.clone(), "#4CC765", [Math.cos(a) * 7.25, -0.02, Math.sin(a) * 7.25]));
    }
    const body = merge([...parts, ...lip]);
    const hull = hullGeometry(merge(parts));
    const deck = toTexture(paintDeck());
    const rug = toTexture(paintRug());
    return {
      body,
      hull,
      toon: makeToonMaterial(),
      ink: makeOutlineMaterial(2.4),
      deck: new THREE.MeshBasicMaterial({ map: deck }),
      rug: new THREE.MeshBasicMaterial({ map: rug, alphaTest: 0.5, alphaToCoverage: true }),
    };
  }, []);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      built.toon.dispose();
      built.ink.dispose();
      built.deck.map?.dispose();
      built.deck.dispose();
      built.rug.map?.dispose();
      built.rug.dispose();
    },
    [built],
  );
  return (
    <group position={position} scale={scale}>
      <mesh geometry={built.body} material={built.toon} />
      <mesh geometry={built.hull} material={built.ink} />
      <mesh material={built.deck} position={[0, 0.252, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[6.9, 40]} />
      </mesh>
      {rug ? (
        <mesh material={built.rug} position={[0.6, 0.262, 1.2]} rotation={[-Math.PI / 2, 0, 0.5]}>
          <planeGeometry args={[4.6, 5.9]} />
        </mesh>
      ) : null}
    </group>
  );
}
