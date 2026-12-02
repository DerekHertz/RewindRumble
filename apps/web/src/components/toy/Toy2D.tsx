/** Flat Canvas-2D bobblehead used when WebGL is unavailable (old phones, headless tests). */
import { useEffect, useRef } from "react";
import { TOY_COLORS } from "@rewind-rumble/design-system";
import type { ToyHatId } from "@rewind-rumble/protocol";
import type { ToyRenderProps } from "./Toy3D";

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawHat(ctx: CanvasRenderingContext2D, hat: ToyHatId, r: number, accent: string) {
  const ink = "#1F1D36";
  ctx.lineWidth = 4;
  ctx.strokeStyle = ink;
  const fillStroke = (fill: string) => {
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.stroke();
  };
  switch (hat) {
    case "none":
      return;
    case "crown":
      ctx.beginPath();
      ctx.moveTo(-r * 0.55, -r * 0.8);
      ctx.lineTo(-r * 0.6, -r * 1.3);
      ctx.lineTo(-r * 0.3, -r * 1.05);
      ctx.lineTo(0, -r * 1.4);
      ctx.lineTo(r * 0.3, -r * 1.05);
      ctx.lineTo(r * 0.6, -r * 1.3);
      ctx.lineTo(r * 0.55, -r * 0.8);
      ctx.closePath();
      fillStroke("#FFC83D");
      return;
    case "beanie":
      ctx.beginPath();
      ctx.arc(0, -r * 0.55, r * 0.85, Math.PI, 0);
      ctx.closePath();
      fillStroke("#FF5C58");
      roundRect(ctx, -r * 0.92, -r * 0.65, r * 1.84, r * 0.25, r * 0.12);
      fillStroke("#FFF8EE");
      ctx.beginPath();
      ctx.arc(0, -r * 1.45, r * 0.17, 0, Math.PI * 2);
      fillStroke("#FFF8EE");
      return;
    case "chef":
      roundRect(ctx, -r * 0.45, -r * 1.25, r * 0.9, r * 0.5, 6);
      fillStroke("#FFFFFF");
      for (const x of [-0.35, 0, 0.35]) {
        ctx.beginPath();
        ctx.arc(x * r, -r * 1.35, r * 0.3, 0, Math.PI * 2);
        fillStroke("#FFFFFF");
      }
      return;
    case "cone":
      ctx.beginPath();
      ctx.moveTo(-r * 0.4, -r * 0.85);
      ctx.lineTo(0, -r * 1.85);
      ctx.lineTo(r * 0.4, -r * 0.85);
      ctx.closePath();
      fillStroke("#FF8C2E");
      roundRect(ctx, -r * 0.55, -r * 0.92, r * 1.1, r * 0.14, 4);
      fillStroke("#FF8C2E");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(-r * 0.22, -r * 1.35, r * 0.44, r * 0.14);
      return;
    case "sunglasses":
      for (const x of [-0.27, 0.27]) {
        roundRect(ctx, x * r - r * 0.22, -r * 0.2, r * 0.44, r * 0.28, 8);
        fillStroke(ink);
      }
      return;
    case "party":
      ctx.beginPath();
      ctx.moveTo(-r * 0.3, -r * 0.85);
      ctx.lineTo(r * 0.15, -r * 1.75);
      ctx.lineTo(r * 0.45, -r * 0.8);
      ctx.closePath();
      fillStroke("#9B7BFF");
      ctx.beginPath();
      ctx.arc(r * 0.15, -r * 1.78, r * 0.11, 0, Math.PI * 2);
      fillStroke("#FFD147");
      return;
    case "cat-ears":
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(side * r * 0.25, -r * 0.92);
        ctx.lineTo(side * r * 0.72, -r * 1.35);
        ctx.lineTo(side * r * 0.8, -r * 0.6);
        ctx.closePath();
        fillStroke(accent);
      }
      return;
  }
}

export default function Toy2D({ color, hat, faceCanvas, faceVersion, bounceKey, onTap, height = 340 }: ToyRenderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wobble = useRef({ a: 0, v: 0 });
  const propsRef = useRef({ color, hat, faceCanvas });
  propsRef.current = { color, hat, faceCanvas };

  useEffect(() => {
    if (bounceKey > 0) wobble.current.v += 4;
  }, [bounceKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let raf = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      const w = wobble.current;
      w.v += (-60 * w.a - 3.5 * w.v) * dt;
      w.a += w.v * dt;
      const { color: c, hat: h, faceCanvas: face } = propsRef.current;
      const dpr = window.devicePixelRatio || 1;
      const cw = canvas.clientWidth || 320;
      const ch = canvas.clientHeight || height;
      if (canvas.width !== cw * dpr) {
        canvas.width = cw * dpr;
        canvas.height = ch * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const { hex, shadow } = TOY_COLORS[c];
      const cx = cw / 2;
      const base = ch - 24;
      const s = Math.min(cw, ch) / 340;
      // Shadow
      ctx.fillStyle = "rgba(31,29,54,0.15)";
      ctx.beginPath();
      ctx.ellipse(cx, base, 90 * s, 14 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      // Body
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#1F1D36";
      roundRect(ctx, cx - 70 * s, base - 120 * s, 140 * s, 115 * s, 38 * s);
      ctx.fillStyle = hex;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = shadow;
      ctx.fillRect(cx - 4 * s, base - 120 * s - 22 * s, 8 * s, 24 * s);
      // Head
      const r = 78 * s;
      ctx.save();
      ctx.translate(cx, base - 150 * s);
      ctx.rotate(w.a * 0.25 + Math.sin(now / 900) * 0.03);
      ctx.translate(0, -r);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = hex;
      ctx.fill();
      ctx.stroke();
      ctx.drawImage(face, -r * 0.82, -r * 0.78, r * 1.64, r * 1.64);
      drawHat(ctx, h, r, shadow);
      ctx.restore();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [height]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="toy-2d"
      data-face-version={faceVersion}
      onPointerDown={() => {
        wobble.current.v += 5;
        onTap?.();
      }}
      style={{ width: "100%", height, display: "block", cursor: "pointer" }}
      aria-label="Your bobblehead toy preview"
      role="img"
    />
  );
}
