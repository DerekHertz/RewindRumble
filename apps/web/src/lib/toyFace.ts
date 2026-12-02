/** Shared crop + face-plate drawing used by the 3D toy, the 2D fallback and the crop editor. */

export interface CropCenter {
  x: number;
  y: number;
  zoom: number;
}

export const DEFAULT_CROP: CropCenter = { x: 0.5, y: 0.42, zoom: 1.2 };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Square source rect (in image pixels) for a crop center, always kept inside the image. */
export function computeCropRect(imgW: number, imgH: number, crop: CropCenter): { sx: number; sy: number; size: number } {
  const zoom = clamp(crop.zoom || 1, MIN_ZOOM, MAX_ZOOM);
  const size = Math.min(imgW, imgH) / zoom;
  const cx = clamp(crop.x * imgW, size / 2, imgW - size / 2);
  const cy = clamp(crop.y * imgH, size / 2, imgH - size / 2);
  return { sx: cx - size / 2, sy: cy - size / 2, size };
}

/** Clamp a crop so the visible square never leaves the photo (normalised 0..1 coordinates). */
export function clampCrop(imgW: number, imgH: number, crop: CropCenter): CropCenter {
  const zoom = clamp(crop.zoom || 1, MIN_ZOOM, MAX_ZOOM);
  const r = computeCropRect(imgW, imgH, { ...crop, zoom });
  return { x: (r.sx + r.size / 2) / imgW, y: (r.sy + r.size / 2) / imgH, zoom };
}

/**
 * Draws the round face plate onto `ctx` (size×size): either the cropped selfie or a cute smiley.
 * The area outside the circle is left transparent so the 3D head colour shows around it.
 */
export function drawFacePlate(
  ctx: CanvasRenderingContext2D,
  size: number,
  img: CanvasImageSource & { width: number; height: number } | null,
  crop: CropCenter,
): void {
  const r = size / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r * 0.94, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = "#FFE7D1";
  ctx.fillRect(0, 0, size, size);

  const w = img ? (img as HTMLImageElement).naturalWidth || img.width : 0;
  const h = img ? (img as HTMLImageElement).naturalHeight || img.height : 0;
  if (img && w > 0 && h > 0) {
    const { sx, sy, size: s } = computeCropRect(w, h, crop);
    ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
    // Soft glossy highlight so the photo reads like a printed toy sticker.
    const g = ctx.createLinearGradient(0, 0, size, size);
    g.addColorStop(0, "rgba(255,255,255,0.28)");
    g.addColorStop(0.45, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  } else {
    drawSmiley(ctx, size);
  }
  ctx.restore();

  // Chunky white sticker rim + ink outline.
  ctx.lineWidth = size * 0.05;
  ctx.strokeStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(r, r, r * 0.92, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = size * 0.018;
  ctx.strokeStyle = "#1F1D36";
  ctx.beginPath();
  ctx.arc(r, r, r * 0.955, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * Face plate for someone without a selfie yet: their initial on a soft tinted disc, with the same
 * white sticker rim + ink outline as `drawFacePlate`, so lobby avatars stay recognisable.
 */
export function drawInitialFace(ctx: CanvasRenderingContext2D, size: number, name: string, tint: string): void {
  const r = size / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r * 0.94, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#FFF8EE";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = tint;
  ctx.globalAlpha = 0.35;
  ctx.fillRect(0, 0, size, size);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#1F1D36";
  ctx.font = `700 ${Math.round(size * 0.5)}px "Fredoka Variable", "Nunito Variable", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initialOf(name), r, r * 1.06);
  ctx.restore();
  ctx.lineWidth = size * 0.05;
  ctx.strokeStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(r, r, r * 0.92, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = size * 0.018;
  ctx.strokeStyle = "#1F1D36";
  ctx.beginPath();
  ctx.arc(r, r, r * 0.955, 0, Math.PI * 2);
  ctx.stroke();
}

/** First visible character of a name, upper-cased ("?" for blank names). */
export function initialOf(name: string): string {
  const ch = Array.from(name.trim())[0];
  return ch ? ch.toLocaleUpperCase() : "?";
}

function drawSmiley(ctx: CanvasRenderingContext2D, size: number): void {
  const u = size / 100;
  ctx.fillStyle = "#1F1D36";
  for (const ex of [36, 64]) {
    ctx.beginPath();
    ctx.ellipse(ex * u, 44 * u, 5.5 * u, 8 * u, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#FFFFFF";
  for (const ex of [38, 66]) {
    ctx.beginPath();
    ctx.arc(ex * u, 40.5 * u, 2.2 * u, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(255, 92, 88, 0.45)";
  for (const cx of [24, 76]) {
    ctx.beginPath();
    ctx.ellipse(cx * u, 60 * u, 8 * u, 5 * u, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#1F1D36";
  ctx.lineWidth = 4 * u;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(50 * u, 58 * u, 13 * u, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
}

/** Loads an image URL (blob:, data:, or same-origin) into an HTMLImageElement. */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't open that photo."));
    img.src = url;
  });
}

/**
 * Shrinks a phone photo to max `maxSide` px JPEG before upload: faster on cellular, under the
 * 10MB selfie limit, and re-encoding drops EXIF (GPS) metadata. Falls back to the original file.
 */
export async function downscaleImage(file: File, maxSide = 1280): Promise<Blob> {
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.88));
      return blob ?? file;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return file;
  }
}

let webglSupport: boolean | null = null;
export function hasWebGL(): boolean {
  if (webglSupport !== null) return webglSupport;
  try {
    const c = document.createElement("canvas");
    webglSupport = !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}
