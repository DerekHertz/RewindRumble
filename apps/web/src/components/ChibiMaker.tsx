/**
 * Selfie-Ready Paper-Mario Chibi Maker (step 1 of /submit).
 * Snap/choose a selfie and drag/zoom it onto the chibi's round head, then pick shirt colour, skin tone, hair
 * style, hair colour and hat — the chibi updates live (3D stage, or the same illustration in 2D) — and Save.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArcadeButton, TOY_COLORS, ToastBanner, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import { parseNickname, type UpdateAvatarRequest } from "@rewind-rumble/protocol";
import type { ChibiHairColorId, ChibiHairStyleId, ChibiSkinId, FamilyMember, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { friendlyError, withVersion, type SubmitApi } from "../api/client";
import { clampCrop, DEFAULT_CROP, downscaleImage, drawFacePlate, loadImage, MAX_ZOOM, MIN_ZOOM, type CropCenter } from "../lib/toyFace";
import { ChibiPreview } from "../kit3d/preview/ChibiPreview";
import { cropSelfie } from "../kit3d/chibi/selfie";
import { HAIR_COLOR_IDS, HAIR_COLORS, HAIR_STYLE_IDS, HAIR_STYLE_OPTIONS, lookForAvatar, SKIN_TONE_IDS, SKIN_TONES, type ChibiLook } from "../kit3d/look";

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

const SKIN_LABELS: Record<ChibiSkinId, string> = {
  porcelain: "Porcelain",
  peach: "Peach",
  honey: "Honey",
  caramel: "Caramel",
  cocoa: "Cocoa",
  umber: "Umber",
  ivory: "Ivory",
  sand: "Sand",
  golden: "Golden",
  olive: "Olive",
  sienna: "Sienna",
  espresso: "Espresso",
};
const HAIR_COLOR_LABELS: Record<ChibiHairColorId, string> = {
  ink: "Midnight",
  chestnut: "Chestnut",
  auburn: "Auburn",
  blonde: "Blonde",
  silver: "Silver",
  bubblegum: "Bubblegum",
  cherry: "Cherry",
  cobalt: "Cobalt",
  emerald: "Emerald",
  lavender: "Lavender",
};

const FACE_SIZE = 512;
const CROP_VIEW = 220;

export interface ChibiMakerProps {
  token: string;
  api: SubmitApi;
  member: FamilyMember;
  onSaved: (member: FamilyMember) => void;
}

/** A labelled radio group of round colour dots (skin tone, hair colour). */
function DotPicker<T extends string>({
  id,
  title,
  options,
  value,
  label,
  color,
  onPick,
}: {
  id: string;
  title: string;
  options: readonly T[];
  value: T;
  label: (v: T) => string;
  color: (v: T) => string;
  onPick: (v: T) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="rr-h3">
        {title}
      </h3>
      <div className="rr-dots" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={value === o}
            aria-label={label(o)}
            title={label(o)}
            className="rr-dot"
            data-selected={value === o}
            style={{ background: color(o) }}
            onClick={() => onPick(o)}
          />
        ))}
      </div>
    </section>
  );
}

/** A labelled radio group of chunky emoji tiles (hair style, hat). */
function TilePicker<T extends string>({
  id,
  title,
  options,
  value,
  onPick,
}: {
  id: string;
  title: string;
  options: ReadonlyArray<{ id: T; emoji: string; label: string }>;
  value: T;
  onPick: (v: T) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="rr-h3">
        {title}
      </h3>
      <div className="rr-hats" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 80px), 1fr))" }} role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className="rr-hat" data-selected={value === o.id} onClick={() => onPick(o.id)}>
            <span className="rr-hat-emoji" aria-hidden>
              {o.emoji}
            </span>
            <span style={{ maxWidth: "100%", overflowWrap: "anywhere" }}>{o.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

const HAIR_TILES = HAIR_STYLE_IDS.map((id) => ({ id, ...HAIR_STYLE_OPTIONS[id] }));

export function avatarRequest(avatar: UpdateAvatarRequest, raw: string): UpdateAvatarRequest | null {
  const nickname = parseNickname(raw);
  return nickname === null ? null : { ...avatar, nickname };
}

export function ChibiMaker({ token, api, member, onSaved }: ChibiMakerProps) {
  const { play } = useArcadeSfx();
  // Older saves have no chibi fields: start from the same stable default the TV shows for this member.
  const [initial] = useState(() => lookForAvatar(member.avatar, member.id));
  const [color, setColor] = useState<ToyColorId>(member.avatar.bodyColor);
  const [hat, setHat] = useState<ToyHatId>(member.avatar.hat);
  const [skin, setSkin] = useState<ChibiSkinId>(initial.skin);
  const [hairStyle, setHairStyle] = useState<ChibiHairStyleId>(initial.hair);
  const [hairColor, setHairColor] = useState<ChibiHairColorId>(initial.hairColor);
  const [crop, setCrop] = useState<CropCenter>(member.avatar.cropCenter ?? DEFAULT_CROP);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [bounceKey, setBounceKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ tone: "success" | "error"; title: string; description?: string } | null>(null);
  const [nickname, setNickname] = useState(member.nickname ?? "");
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

  useEffect(
    () => () => {
      if (localUrl) URL.revokeObjectURL(localUrl);
    },
    [localUrl],
  );

  // Redraw the round crop editor whenever photo or crop changes.
  useEffect(() => {
    const ctx = faceCanvas.getContext("2d");
    if (!ctx) return;
    drawFacePlate(ctx, FACE_SIZE, img, crop);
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

  // The selfie stitched onto the chibi's head (deferred so dragging the crop stays smooth).
  const selfieNow = useMemo(() => (img ? cropSelfie(img, crop) : null), [img, crop]);
  const selfie = useDeferredValue(selfieNow);
  const look = useMemo<ChibiLook>(() => ({ shirt: color, hat, skin, hair: hairStyle, hairColor, face: "happy" }), [color, hat, skin, hairStyle, hairColor]);

  const pick =
    <T,>(set: (v: T) => void, sound: "pop" | "boing") =>
    (v: T) => {
      set(v);
      setDirty(true);
      play(sound);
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

  const request = avatarRequest(
    {
      bodyColor: color,
      hat,
      skinTone: skin,
      hairStyle,
      hairColor,
      cropCenter: img ? { x: round3(crop.x), y: round3(crop.y), zoom: round3(crop.zoom) } : undefined,
    },
    nickname,
  );

  const save = async () => {
    if (!request) return;
    setSaving(true);
    setToast(null);
    try {
      if (pendingFile) {
        const blob = await downscaleImage(pendingFile);
        await api.uploadSelfie(token, blob, "selfie.jpg");
      }
      const updated = await api.updateAvatar(token, request);
      setNickname(updated.nickname ?? "");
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
        <ChibiPreview look={look} selfie={selfie} bounceKey={bounceKey} onTap={() => play("boing")} />
        <p className="rr-hint">👆 Tap your chibi to flip it around</p>
      </ToyCard>

      <div className="rr-maker-controls">
        <label>
          Nickname on TV (optional)
          <input
            className="rr-input"
            type="text"
            data-testid="chibi-nickname"
            placeholder={member.name}
            value={nickname}
            disabled={saving}
            aria-invalid={!request}
            onChange={(event) => {
              setNickname(event.target.value);
              setDirty(true);
            }}
          />
        </label>
        {!request && <p role="alert">Use up to 30 characters without control characters.</p>}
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
                <p className="rr-hint">✋ Drag the photo to center your face — it lands right on your chibi’s head</p>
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
                <button
                  type="button"
                  className="rr-link-button"
                  onClick={() => {
                    play("click");
                    setCrop(DEFAULT_CROP);
                    bounce();
                  }}
                >
                  Reset position
                </button>
              </div>
            </div>
          ) : (
            <p className="rr-hint">No photo yet — your chibi wears a drawn happy face until you add one. 😊</p>
          )}
        </section>

        <section aria-labelledby="color-h">
          <h3 id="color-h" className="rr-h3">
            2. Shirt color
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
                onClick={() => pick(setColor, "pop")(c)}
              >
                <span className="rr-swatch-label">{TOY_COLORS[c].label}</span>
              </button>
            ))}
          </div>
        </section>

        <DotPicker id="skin-h" title="3. Skin tone" options={SKIN_TONE_IDS} value={skin} label={(s) => SKIN_LABELS[s]} color={(s) => SKIN_TONES[s].base} onPick={pick(setSkin, "pop")} />
        <TilePicker id="hair-h" title="4. Hair style" options={HAIR_TILES} value={hairStyle} onPick={pick(setHairStyle, "boing")} />
        <DotPicker
          id="haircolor-h"
          title="5. Hair color"
          options={HAIR_COLOR_IDS}
          value={hairColor}
          label={(h) => HAIR_COLOR_LABELS[h]}
          color={(h) => HAIR_COLORS[h].base}
          onPick={pick(setHairColor, "pop")}
        />
        <TilePicker id="hat-h" title="6. Pick a hat" options={HAT_OPTIONS} value={hat} onPick={pick(setHat, "boing")} />

        {toast ? <ToastBanner tone={toast.tone} title={toast.title} description={toast.description} /> : null}

        <ArcadeButton variant="mint" size="xl" fullWidth disabled={saving || !request} onClick={save}>
          {saving ? "Saving your toy…" : savedOnce && !dirty ? "✅ Saved! (tap to save again)" : "💾 Save My Toy"}
        </ArcadeButton>
      </div>
    </div>
  );
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
