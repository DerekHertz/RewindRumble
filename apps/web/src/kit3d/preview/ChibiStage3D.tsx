/**
 * The /submit maker's live 3D preview: the player's chibi standee on a little floating wooden stage. Tap to
 * paper-flip it around; every customisation change makes it hop.
 */
import { Canvas } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Chibi } from "../Chibi";
import { Platform } from "../Platform";
import { StageCamera } from "../StageCamera";
import { CAMERA_POSITION } from "../stage";
import type { ChibiPreviewProps } from "./types";

const TARGET: readonly [number, number, number] = [0, 2.3, 0];

export default function ChibiStage3D({ look, selfie, bounceKey, onTap }: ChibiPreviewProps) {
  const [facing, setFacing] = useState<1 | -1>(1);
  const [hopping, setHopping] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setHopping(true);
    const t = setTimeout(() => setHopping(false), 1250);
    return () => clearTimeout(t);
  }, [bounceKey]);

  return (
    <Canvas
      className="rr-chibi-canvas"
      orthographic
      flat
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true }}
      camera={{ position: CAMERA_POSITION.toArray(), zoom: 40, near: 1, far: 400 }}
      onPointerDown={() => {
        setFacing((f) => (f === 1 ? -1 : 1));
        onTap?.();
      }}
    >
      <StageCamera target={TARGET} viewHeight={9.5} minAspect={0.8} />
      <Platform position={[0, -0.3, 0]} scale={0.42} rug={false} />
      <Chibi look={look} pose={hopping ? "jump" : "idle"} selfie={selfie} facing={facing} position={[0, -0.18, 0]} height={6.6} travel cellPx={360} />
    </Canvas>
  );
}
