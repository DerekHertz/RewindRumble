/** The two R3F scenes of the /3d-kit showcase: the cel_01 lobby diorama and the chibi studio. */
import { useMemo } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { Chibi } from "./Chibi";
import { SkyClouds } from "./Clouds";
import { FxCard } from "./Fx";
import { DECK_TOP, Island } from "./Island";
import { chaosQuaternion, QrSlab } from "./QrSlab";
import { fromRef, RIGHT, UP } from "./stage";
import { StageCamera } from "./StageCamera";
import { Platform } from "./Platform";
import type { ChibiLook, ChibiPose } from "./look";

function useAspect() {
  const size = useThree((s) => s.size);
  return size.width / Math.max(1, size.height);
}

/** Diorama chibi card height: figure ≈ 3.2 units, the reference's chunky standee scale. */
const DIORAMA_H = 4.9;

const LOOKS = {
  tooter: { shirt: "lavender", skin: "peach", hair: "tuft", hairColor: "ink", hat: "none", face: "mischievous" },
  crown: { shirt: "berry", skin: "honey", hair: "bob", hairColor: "chestnut", hat: "crown", face: "happy" },
  beanie: { shirt: "sunbeam", skin: "caramel", hair: "tuft", hairColor: "ink", hat: "beanie", face: "idle" },
  chef: { shirt: "coral", skin: "honey", hair: "tuft", hairColor: "ink", hat: "chef", face: "shocked", outfit: "chef-coat" },
  cone: { shirt: "sky", skin: "peach", hair: "spiky", hairColor: "chestnut", hat: "cone", face: "happy" },
} satisfies Record<string, ChibiLook>;

const DIORAMA_ISLAND_SCALE = 0.85;
const ORIGIN = new THREE.Vector3();

export function LobbyScene({
  joinUrl,
  snapped,
  onProgress,
  selfie,
}: {
  joinUrl: string;
  snapped: boolean;
  onProgress: (t: number) => void;
  /** Optional selfie for the crowned clinger (shows the stitched head in the composition). */
  selfie: CanvasImageSource | null;
}) {
  const aspect = useAspect();
  const at = (px: number, py: number, depth = 0) => fromRef(px, py, depth, aspect);
  // The lobby island grew (10.6 × 11.6 deck); the diorama shows it at 0.85 so it sits fully in frame,
  // left of the slab clingers and clear of the lobby card and the snap button.
  const islandPos = useMemo(() => fromRef(342, 482, 0, aspect), [aspect]);
  const chaos = useMemo(() => ({ position: fromRef(876, 292, 0, aspect), quaternion: chaosQuaternion(), scale: 1.28 }), [aspect]);
  const tooter = islandPos.clone().add(new THREE.Vector3(2.5, DECK_TOP, 0.4).multiplyScalar(DIORAMA_ISLAND_SCALE));
  const tootCloud = tooter.clone().addScaledVector(RIGHT, 3.3).addScaledVector(UP, 1.6);

  return (
    <>
      <StageCamera />
      <SkyClouds aspect={aspect} />
      <group position={islandPos} scale={DIORAMA_ISLAND_SCALE}>
        <Island position={ORIGIN} />
      </group>
      <Chibi look={LOOKS.tooter} pose="toot" facing={-1} position={tooter.toArray()} height={DIORAMA_H} autoFace />
      <FxCard kind="toot" position={tootCloud} height={3.9} phase={0.4} />

      <QrSlab url={joinUrl} snapped={snapped} chaos={chaos} onProgress={onProgress} />
      <Chibi look={LOOKS.crown} selfie={selfie} pose="cling" facing={1} position={at(590, 360, 2).toArray()} height={DIORAMA_H} shadow={false} phase={1.1} />
      <Chibi look={LOOKS.beanie} pose="cling" facing={1} position={at(770, 505, 9).toArray()} height={DIORAMA_H} shadow={false} phase={0.3} />
      <FxCard kind="burst" position={at(1030, 418, 9)} height={4.6} roll={0.1} />
      <FxCard kind="speed" position={at(1128, 392, 10)} height={1.3} roll={0.42} phase={0.5} />
      <Chibi look={LOOKS.chef} pose="yeet" facing={1} position={at(1150, 500, 11).toArray()} height={DIORAMA_H} roll={-0.5} shadow={false} autoFace phase={0.8} />
      <FxCard kind="speed" position={at(1140, 318, 10)} height={1.4} roll={0.5} />
      <Chibi look={LOOKS.cone} pose="yeet" facing={1} position={at(1212, 345, 11).toArray()} height={DIORAMA_H} roll={-1.05} shadow={false} phase={2.2} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Chibi studio
// ---------------------------------------------------------------------------

/** The cast standing around the back of the stage: every hat, hair style, skin tone and hair colour. */
const LINEUP: Array<{ look: ChibiLook; pose: ChibiPose; x: number; z: number; facing: 1 | -1 }> = [
  { look: { shirt: "coral", skin: "peach", hair: "tuft", hairColor: "ink", hat: "crown", face: "happy" }, pose: "idle", x: -4.9, z: -1.6, facing: 1 },
  { look: { shirt: "sky", skin: "caramel", hair: "bob", hairColor: "chestnut", hat: "beanie", face: "idle" }, pose: "idle", x: -3.2, z: -3.9, facing: 1 },
  { look: { shirt: "coral", skin: "porcelain", hair: "tuft", hairColor: "auburn", hat: "chef", face: "shocked", outfit: "chef-coat" }, pose: "idle", x: -0.6, z: -5.0, facing: 1 },
  { look: { shirt: "mint", skin: "honey", hair: "spiky", hairColor: "auburn", hat: "cone", face: "happy" }, pose: "jump", x: 2.2, z: -4.8, facing: -1 },
  { look: { shirt: "berry", skin: "cocoa", hair: "curly", hairColor: "ink", hat: "sunglasses", face: "mischievous" }, pose: "idle", x: 4.4, z: -3.2, facing: -1 },
  { look: { shirt: "sunbeam", skin: "umber", hair: "bun", hairColor: "bubblegum", hat: "party", face: "happy" }, pose: "idle", x: 5.4, z: -0.6, facing: -1 },
  { look: { shirt: "tangerine", skin: "porcelain", hair: "bald", hairColor: "silver", hat: "cat-ears", face: "mischievous" }, pose: "idle", x: -5.6, z: 1.2, facing: 1 },
];

export function StudioScene({
  look,
  pose,
  facing,
  selfie,
  onFlip,
}: {
  look: ChibiLook;
  pose: ChibiPose;
  facing: 1 | -1;
  /** When set, the hero wears it and an illustrated twin stands beside it for comparison. */
  selfie: CanvasImageSource | null;
  onFlip: () => void;
}) {
  const aspect = useAspect();
  const center = useMemo(() => fromRef(470, 540, 0, aspect), [aspect]);
  const spot = (x: number, z: number) => center.clone().add(new THREE.Vector3(x, 0.28, z)).toArray();
  return (
    <>
      <StageCamera />
      <SkyClouds aspect={aspect} />
      <Platform position={center} />
      {LINEUP.map((c, i) => (
        <Chibi key={c.look.hat} look={c.look} pose={c.pose} facing={c.facing} position={spot(c.x, c.z)} height={4.2} travel phase={i * 0.7} cellPx={240} />
      ))}
      {selfie ? (
        <>
          <Chibi look={look} pose={pose} facing={1} position={spot(-0.4, 2.6)} height={7.2} travel cellPx={400} phase={0.35} />
          <Chibi look={look} selfie={selfie} pose={pose} facing={facing} position={spot(3.6, 1.4)} height={7.2} travel cellPx={400} onTap={onFlip} />
        </>
      ) : (
        <Chibi look={look} pose={pose} facing={facing} position={spot(2.6, 2.6)} height={7.6} travel cellPx={420} onTap={onFlip} />
      )}
    </>
  );
}
