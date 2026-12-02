/**
 * A painted, photo-soft sample portrait for the /3d-kit studio's "stitch a selfie" preview — so the kit
 * can demo the selfie head without shipping anyone's real face. Soft gradients + blur + film grain read
 * as a photo once it is cropped onto a chibi head.
 */
let cached: HTMLCanvasElement | null = null;

export function sampleSelfie(px = 384): HTMLCanvasElement {
  if (cached && cached.width === px) return cached;
  const c = document.createElement("canvas");
  c.width = px;
  c.height = px;
  const ctx = c.getContext("2d");
  if (!ctx) return c;
  const u = px / 100;
  const ell = (x: number, y: number, rx: number, ry: number, rot = 0) => {
    ctx.beginPath();
    ctx.ellipse(x * u, y * u, rx * u, ry * u, rot, 0, Math.PI * 2);
  };

  // Window-lit living-room backdrop.
  const bg = ctx.createLinearGradient(0, 0, px, px);
  bg.addColorStop(0, "#9FB7D9");
  bg.addColorStop(0.55, "#D8C3A5");
  bg.addColorStop(1, "#B98E6A");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, px, px);

  ctx.filter = `blur(${Math.max(1, px / 160)}px)`;
  // Hoodie shoulders.
  ctx.fillStyle = "#3F6FB5";
  ell(50, 104, 44, 22);
  ctx.fill();
  // Neck.
  ctx.fillStyle = "#C98A62";
  ctx.fillRect(41 * u, 70 * u, 18 * u, 18 * u);
  // Back hair volume.
  ctx.fillStyle = "#3A2418";
  ell(50, 40, 33, 34);
  ctx.fill();
  // Face with soft key light from the upper right.
  const skin = ctx.createRadialGradient(58 * u, 40 * u, 2 * u, 50 * u, 50 * u, 32 * u);
  skin.addColorStop(0, "#F3C39E");
  skin.addColorStop(0.6, "#E0A37C");
  skin.addColorStop(1, "#B9785A");
  ctx.fillStyle = skin;
  ell(50, 50, 24, 29);
  ctx.fill();
  // Ears.
  ctx.fillStyle = "#D99B74";
  ell(26.5, 52, 4, 6.5);
  ctx.fill();
  ell(73.5, 52, 4, 6.5);
  ctx.fill();
  // Fringe.
  ctx.fillStyle = "#3A2418";
  ctx.beginPath();
  ctx.moveTo(24 * u, 44 * u);
  ctx.quadraticCurveTo(26 * u, 14 * u, 52 * u, 15 * u);
  ctx.quadraticCurveTo(78 * u, 16 * u, 76 * u, 44 * u);
  ctx.quadraticCurveTo(64 * u, 28 * u, 46 * u, 31 * u);
  ctx.quadraticCurveTo(32 * u, 33 * u, 24 * u, 44 * u);
  ctx.fill();
  ctx.filter = `blur(${Math.max(0.5, px / 320)}px)`;
  // Brows, eyes, smile.
  ctx.strokeStyle = "#3A2418";
  ctx.lineCap = "round";
  ctx.lineWidth = 2.2 * u;
  for (const x of [39, 61]) {
    ctx.beginPath();
    ctx.moveTo((x - 6) * u, 40 * u);
    ctx.quadraticCurveTo(x * u, 37.5 * u, (x + 6) * u, 40 * u);
    ctx.stroke();
    ctx.fillStyle = "#FFFFFF";
    ell(x, 47, 5, 3.2);
    ctx.fill();
    ctx.fillStyle = "#4A3020";
    ell(x + 0.6, 47, 2.6, 2.8);
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    ell(x + 1.6, 46, 0.8, 0.8);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(225,120,110,0.35)";
  ell(35, 58, 5, 3);
  ctx.fill();
  ell(65, 58, 5, 3);
  ctx.fill();
  ctx.strokeStyle = "rgba(150,80,60,0.75)";
  ctx.lineWidth = 1.6 * u;
  ctx.beginPath();
  ctx.moveTo(49 * u, 50 * u);
  ctx.quadraticCurveTo(47 * u, 57 * u, 51 * u, 58 * u);
  ctx.stroke();
  ctx.fillStyle = "#A8423F";
  ctx.beginPath();
  ctx.moveTo(40 * u, 64 * u);
  ctx.quadraticCurveTo(50 * u, 67 * u, 60 * u, 64 * u);
  ctx.quadraticCurveTo(50 * u, 75 * u, 40 * u, 64 * u);
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(43 * u, 64.6 * u, 14 * u, 2.4 * u);
  ctx.filter = "none";

  // Film grain.
  const img = ctx.getImageData(0, 0, px, px);
  let seed = 7;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const n = ((seed >> 16) % 13) - 6;
    img.data[i] = img.data[i]! + n;
    img.data[i + 1] = img.data[i + 1]! + n;
    img.data[i + 2] = img.data[i + 2]! + n;
  }
  ctx.putImageData(img, 0, 0);
  cached = c;
  return c;
}
