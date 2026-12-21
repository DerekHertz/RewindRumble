let painting: HTMLCanvasElement | undefined;
let url: string | undefined;

export function tomatoSplatCanvas() {
  if (painting) return painting;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const outline of [true, false]) {
    ctx.fillStyle = ctx.strokeStyle = outline ? "#670e29" : "#f02626";
    ctx.lineWidth = outline ? 24 : 16;
    ctx.beginPath();
    for (let i = 0; i < 32; i++) {
      const a = (i * Math.PI) / 16;
      const r = i % 2 ? 54 : 89 + 18 * Math.sin(i * 4);
      ctx.lineTo(128 + r * Math.cos(a), 102 + 0.8 * r * Math.sin(a));
    }
    ctx.closePath();
    ctx.fill();
    for (const [x, y] of [
      [83, 196],
      [116, 236],
      [165, 207],
      [184, 164],
    ]) {
      ctx.moveTo(x!, 120);
      ctx.lineTo(x!, y!);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 9; i++) {
    ctx.fillStyle = i < 3 ? "#fff6cc" : "#ffb531";
    ctx.beginPath();
    ctx.ellipse(125 + 46 * Math.cos(i * 0.7 + 3.3), 102 + 32 * Math.sin(i * 0.7 + 3.3), 8, 4, i * 0.7 + 1.7, 0, Math.PI * 2);
    ctx.fill();
  }
  painting = canvas;
  return canvas;
}

export const tomatoSplatDataUrl = () => (url ??= tomatoSplatCanvas().toDataURL());
