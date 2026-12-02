/**
 * Live renderer telemetry: FPS (0.5s window) plus `gl.info.render` draw calls and triangles of the last
 * frame. Also mirrored on `window.__kit3d` so headless checks read the same numbers the badge shows.
 */
import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";

export interface TelemetrySample {
  fps: number;
  calls: number;
  triangles: number;
}

declare global {
  interface Window {
    __kit3d?: TelemetrySample & { maxCalls: number; maxTriangles: number; morph?: number };
  }
}

export function TelemetryProbe({ onSample }: { onSample: (s: TelemetrySample) => void }) {
  const gl = useThree((s) => s.gl);
  const acc = useRef({ frames: 0, time: 0, maxCalls: 0, maxTris: 0 });
  useFrame((_, dt) => {
    // useFrame runs before this frame's render, so info holds the previous frame's totals.
    const { calls, triangles } = gl.info.render;
    const a = acc.current;
    a.frames += 1;
    a.time += dt;
    a.maxCalls = Math.max(a.maxCalls, calls);
    a.maxTris = Math.max(a.maxTris, triangles);
    if (a.time >= 0.5) {
      const sample = { fps: Math.round(a.frames / a.time), calls, triangles };
      window.__kit3d = { ...window.__kit3d, ...sample, maxCalls: a.maxCalls, maxTriangles: a.maxTris };
      onSample(sample);
      a.frames = 0;
      a.time = 0;
    }
  });
  return null;
}
