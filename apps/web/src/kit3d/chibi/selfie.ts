/** Turns a photo + saved crop into the square face image the chibi illustrator stitches onto the head. */
import { useEffect, useState } from "react";
import { useStable } from "../../lib/useOnce";
import { computeCropRect, DEFAULT_CROP, loadImage, type CropCenter } from "../../lib/toyFace";

export const SELFIE_PX = 192;

type Photo = CanvasImageSource & { width: number; height: number };

export function cropSelfie(img: Photo, crop: CropCenter = DEFAULT_CROP, px = SELFIE_PX): HTMLCanvasElement {
  const w = (img as HTMLImageElement).naturalWidth || img.width;
  const h = (img as HTMLImageElement).naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = px;
  c.height = px;
  const ctx = c.getContext("2d");
  if (ctx && w > 0 && h > 0) {
    const { sx, sy, size } = computeCropRect(w, h, crop);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, size, size, 0, 0, px, px);
  }
  return c;
}

/** Loads `url` and crops it; `null` until it loads (or when there is no selfie / it fails to load). */
export function useSelfieFace(url: string | null | undefined, crop: CropCenter | undefined): HTMLCanvasElement | null {
  const [face, setFace] = useState<HTMLCanvasElement | null>(null);
  // Same crop numbers, new object: do not reload the photo.
  const stableCrop = useStable(crop ? `${crop.x},${crop.y},${crop.zoom}` : "", crop);
  useEffect(() => {
    if (!url) {
      setFace(null);
      return;
    }
    let cancelled = false;
    loadImage(url).then(
      (img) => !cancelled && setFace(cropSelfie(img, stableCrop)),
      () => !cancelled && setFace(null),
    );
    return () => {
      cancelled = true;
    };
  }, [url, stableCrop]);
  return face;
}
