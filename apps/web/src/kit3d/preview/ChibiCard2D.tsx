/**
 * WebGL-free chibi preview (and the placeholder while three.js loads): the same Canvas2D illustration the
 * 3D standee uses, idling with a blink and hopping on every change. Tap to flip it around.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { CELL_UNITS_H, CELL_UNITS_W, drawChibi, FRAME_RIGS } from "../chibi/drawChibi";
import type { ChibiPreviewProps } from "./types";

const W = 280;
const H = Math.round((W * CELL_UNITS_H) / CELL_UNITS_W);

export function ChibiCard2D({ look, selfie, bounceKey, onTap }: ChibiPreviewProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [facing, setFacing] = useState<1 | -1>(1);
  const hopAt = useRef(-1);
  const first = useRef(true);
  const reduced = useMemo(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true, []);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    hopAt.current = performance.now();
  }, [bounceKey]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    let raf = 0;
    const draw = (now: number) => {
      const age = (now - hopAt.current) / 1000;
      const hop = hopAt.current >= 0 && age < 0.7 ? Math.sin((age / 0.7) * Math.PI) : 0;
      const blink = now % 3400 > 3250;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const s = W / CELL_UNITS_W;
      // Contact shadow on the floor.
      ctx.fillStyle = "rgba(31,29,54,0.18)";
      ctx.beginPath();
      ctx.ellipse(W / 2, H - 14, 70 * (1 - hop * 0.35), 12 * (1 - hop * 0.35), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(W / 2, 0);
      ctx.scale(facing, 1);
      ctx.translate(-W / 2, -hop * 40 - 6);
      ctx.scale(s, s);
      drawChibi(ctx, look, hop > 0 ? FRAME_RIGS.jump : blink ? FRAME_RIGS.blink : FRAME_RIGS.idle, look.face, selfie);
      ctx.restore();
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [look, selfie, facing, reduced]);

  return (
    <canvas
      ref={ref}
      className="rr-chibi-canvas rr-chibi-2d"
      style={{ width: W, height: H }}
      onPointerDown={() => {
        setFacing((f) => (f === 1 ? -1 : 1));
        onTap?.();
      }}
    />
  );
}
