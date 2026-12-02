/**
 * Live Selfie → 3D Bobblehead Toy Maker.
 * Pick a colour + hat, snap/choose a selfie, drag/zoom the crop, see it live on the toy, Save.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArcadeButton, TOY_COLORS, ToastBanner, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { friendlyError, withVersion, type SubmitApi } from "../api/client";
import {
  clampCrop,
  DEFAULT_CROP,
  downscaleImage,
  drawFacePlate,
  loadImage,
  MAX_ZOOM,
  MIN_ZOOM,
  type CropCenter,
} from "../lib/toyFace";
import { ToyPreview } from "./toy/ToyPreview";

export const HAT_OPTIONS: Array<{ id: ToyHatId; emoji: string; label: string }> = [
  { id: "none", emoji: "🙂", label: "No Hat" },
  { id: "crown", emoji: "👑", label: "Crown" },
  { id: "beanie", emoji: "🧶", label: "Beanie" },
  { id: "chef", emoji: "👨‍🍳", label: "Chef Hat" },
  { id: "cone", emoji: "🚧", label: "Traffic Cone" },
  { id: "sunglasses", emoji: "😎", label: "Shades" },
  { id: "party", emoji: "🥳", label: "Party Hat" },
  { id: "cat-ears", emoji: "🐱", label: "Cat Ears" },
];

const COLOR_IDS = Object.keys(TOY_COLORS) as ToyColorId[];
const FACE_SIZE = 512;
const CROP_VIEW = 220;

export interface BobbleheadMakerProps {
  token: string;
  api: SubmitApi;
  member: FamilyMember;
  onSaved: (member: FamilyMember) => void;
}

export function BobbleheadMaker({ token, api, member, onSaved }: BobbleheadMakerProps) {
  const { play } = useArcadeSfx();
  const [color, setColor] = useState<ToyColorId>(member.avatar.bodyColor);
  const [hat, setHat] = useState<ToyHatId>(member.avatar.hat);
  const [crop, setCrop] = useState<CropCenter>(member.avatar.cropCenter ?? DEFAULT_CROP);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [faceVersion, setFaceVersion] = useState(0);
  const [bounceKey, setBounceKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ tone: "success" | "error"; title: string; description?: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [selfieBust, setSelfieBust] = useState(0);

  const faceCanvas = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = FACE_SIZE;
    c.height = FACE_SIZE;
    return c;
  }, []);
  const cropCanvasRef = useRef<HTMLCanvasElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);

  const remoteSelfie = api.selfieUrl(token, member);
  const imageUrl = localUrl ?? (remoteSelfie ? withVersion(remoteSelfie, selfieBust || undefined) : null);

  // Load whichever photo is current (fresh pick or the saved selfie).
  useEffect(() => {
    let cancelled = false;
    if (!imageUrl) {
      setImg(null);
      return;
    }
    loadImage(imageUrl)
      .then((loaded) => !cancelled && setImg(loaded))
      .catch(() => !cancelled && setImg(null));
    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  useEffect(() => () => {
    if (localUrl) URL.revokeObjectURL(localUrl);
  }, [localUrl]);

  // Redraw the face plate (shared by the toy & the crop editor) whenever photo or crop changes.
  useEffect(() => {
    const ctx = faceCanvas.getContext("2d");
    if (!ctx) return;
    drawFacePlate(ctx, FACE_SIZE, img, crop);
    setFaceVersion((v) => v + 1);
    const view = cropCanvasRef.current?.getContext("2d");
    if (view && cropCanvasRef.current) {
      const dpr = window.devicePixelRatio || 1;
      cropCanvasRef.current.width = CROP_VIEW * dpr;
      cropCanvasRef.current.height = CROP_VIEW * dpr;
      view.setTransform(dpr, 0, 0, dpr, 0, 0);
      view.clearRect(0, 0, CROP_VIEW, CROP_VIEW);
      view.drawImage(faceCanvas, 0, 0, CROP_VIEW, CROP_VIEW);
    }
  }, [img, crop, faceCanvas]);

  const bounce = useCallback(() => setBounceKey((k) => k + 1), []);

  const pickColor = (c: ToyColorId) => {
    setColor(c);
    setDirty(true);
    play("pop");
    bounce();
  };
  const pickHat = (h: ToyHatId) => {
    setHat(h);
    setDirty(true);
    play("boing");
    bounce();
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
      setToast({ tone: "error", title: "That's not a photo", description: "Please pick a picture of your face." });
      return;
    }
    setToast(null);
    setPendingFile(file);
    setLocalUrl(URL.createObjectURL(file));
    setCrop(DEFAULT_CROP);
    setDirty(true);
    play("snap");
    bounce();
  };

  // ---- Drag-to-move crop ----
  const drag = useRef<{ x: number; y: number; crop: CropCenter } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!img) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, crop };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = drag.current;
    if (!start || !img) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const visible = Math.min(w, h) / start.crop.zoom; // image px shown across the view
    const pxPerView = visible / CROP_VIEW;
    const dx = ((e.clientX - start.x) * pxPerView) / w;
    const dy = ((e.clientY - start.y) * pxPerView) / h;
    setCrop(clampCrop(w, h, { ...start.crop, x: start.crop.x - dx, y: start.crop.y - dy }));
    setDirty(true);
  };
  const onPointerUp = () => {
    if (drag.current) bounce();
    drag.current = null;
  };

  const zoomBy = (delta: number) => {
    if (!img) return;
    play("click");
    setCrop((c) => clampCrop(img.naturalWidth, img.naturalHeight, { ...c, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.zoom + delta)) }));
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    setToast(null);
    try {
      let updated = member;
      if (pendingFile) {
        const blob = await downscaleImage(pendingFile);
        updated = await api.uploadSelfie(token, blob, "selfie.jpg");
      }
      updated = await api.updateAvatar(token, {
        bodyColor: color,
        hat,
        cropCenter: img ? { x: round3(crop.x), y: round3(crop.y), zoom: round3(crop.zoom) } : undefined,
      });
      if (pendingFile) {
        setPendingFile(null);
        setLocalUrl(null);
        setSelfieBust(Date.now());
      }
      setDirty(false);
      setSavedOnce(true);
      play("fanfare");
      bounce();
      setToast({ tone: "success", title: "Your toy is saved! 🎉", description: "Looking good. On to your photos next!" });
      onSaved(updated);
    } catch (e) {
      play("toot");
      setToast({ tone: "error", title: "Couldn't save your toy", description: friendlyError(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rr-maker">
      <ToyCard padding="sm" className="rr-maker-stage">
        <ToyPreview
          color={color}
          hat={hat}
          faceCanvas={faceCanvas}
          faceVersion={faceVersion}
          bounceKey={bounceKey}
          onTap={() => play("boing")}
        />
        <p className="rr-hint">👆 Tap the toy to bobble it • drag to spin it around</p>
      </ToyCard>

      <div className="rr-maker-controls">
        <section aria-labelledby="selfie-h">
          <h3 id="selfie-h" className="rr-h3">
            1. Your face
          </h3>
          <div className="rr-row rr-wrap">
            <ArcadeButton variant="coral" size="lg" onClick={() => cameraInput.current?.click()} icon={<span aria-hidden>📸</span>}>
              Take a Selfie
            </ArcadeButton>
            <ArcadeButton variant="neutral" size="lg" onClick={() => galleryInput.current?.click()} icon={<span aria-hidden>🖼️</span>}>
              Choose a Photo
            </ArcadeButton>
          </div>
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="user"
            hidden
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <input
            ref={galleryInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {img ? (
            <div className="rr-crop">
              <canvas
                ref={cropCanvasRef}
                className="rr-crop-canvas"
                style={{ width: CROP_VIEW, height: CROP_VIEW }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                aria-label="Drag to move your face into the circle"
              />
              <div className="rr-crop-tools">
                <p className="rr-hint">✋ Drag the photo to center your face</p>
                <div className="rr-row">
                  <ArcadeButton variant="neutral" onClick={() => zoomBy(-0.25)} aria-label="Zoom out">
                    ➖
                  </ArcadeButton>
                  <input
                    type="range"
                    className="rr-range"
                    min={MIN_ZOOM}
                    max={MAX_ZOOM}
                    step={0.05}
                    value={crop.zoom}
                    aria-label="Zoom"
                    onChange={(e) => {
                      const zoom = Number(e.target.value);
                      setCrop((c) => clampCrop(img.naturalWidth, img.naturalHeight, { ...c, zoom }));
                      setDirty(true);
                    }}
                  />
                  <ArcadeButton variant="neutral" onClick={() => zoomBy(0.25)} aria-label="Zoom in">
                    ➕
                  </ArcadeButton>
                </div>
                <button type="button" className="rr-link-button" onClick={() => {
                    play("click");
                    setCrop(DEFAULT_CROP);
                    bounce();
                  }}>
                  Reset position
                </button>
              </div>
            </div>
          ) : (
            <p className="rr-hint">No photo yet — your toy wears a happy face until you add one. 😊</p>
          )}
        </section>

        <section aria-labelledby="color-h">
          <h3 id="color-h" className="rr-h3">
            2. Toy color
          </h3>
          <div className="rr-swatches" role="radiogroup" aria-labelledby="color-h">
            {COLOR_IDS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                className="rr-swatch"
                data-selected={color === c}
                style={{ background: TOY_COLORS[c].hex, boxShadow: `0 4px 0 ${TOY_COLORS[c].shadow}` }}
                onClick={() => pickColor(c)}
              >
                <span className="rr-swatch-label">{TOY_COLORS[c].label}</span>
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="hat-h">
          <h3 id="hat-h" className="rr-h3">
            3. Pick a hat
          </h3>
          <div className="rr-hats" role="radiogroup" aria-labelledby="hat-h">
            {HAT_OPTIONS.map((h) => (
              <button
                key={h.id}
                type="button"
                role="radio"
                aria-checked={hat === h.id}
                className="rr-hat"
                data-selected={hat === h.id}
                onClick={() => pickHat(h.id)}
              >
                <span className="rr-hat-emoji" aria-hidden>
                  {h.emoji}
                </span>
                {h.label}
              </button>
            ))}
          </div>
        </section>

        {toast ? <ToastBanner tone={toast.tone} title={toast.title} description={toast.description} /> : null}

        <ArcadeButton variant="mint" size="xl" fullWidth disabled={saving} onClick={save}>
          {saving ? "Saving your toy…" : savedOnce && !dirty ? "✅ Saved! (tap to save again)" : "💾 Save My Toy"}
        </ArcadeButton>
      </div>
    </div>
  );
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
