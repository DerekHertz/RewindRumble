import React from "react";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { TOY_RAMPS } from "../tokens";
import { cx, hashString, type CSSVars } from "../util";

const INK = "#1F1D36";
const SW = 5;

/** Tiny hat stickers. Drawn on a 100×70 board, brim/bottom edge at y≈64. */
const HATS: Record<Exclude<ToyHatId, "none">, React.ReactNode> = {
  crown: (
    <>
      <path d="M12 62 L15 20 L33 40 L50 10 L67 40 L85 20 L88 62 Z" fill="#FFD147" />
      <rect x="12" y="50" width="76" height="13" rx="3" fill="#FFB020" />
      <circle cx="50" cy="35" r="6" fill="#FF5C58" />
      <circle cx="15" cy="18" r="4.5" fill="#FFF8EE" />
      <circle cx="50" cy="8" r="4.5" fill="#FFF8EE" />
      <circle cx="85" cy="18" r="4.5" fill="#FFF8EE" />
    </>
  ),
  beanie: (
    <>
      <path d="M16 56 C16 18 84 18 84 56 Z" fill="#FF5C58" />
      <rect x="10" y="48" width="80" height="17" rx="8" fill="#FF8D8A" />
      <path d="M26 50v14M38 50v14M50 50v14M62 50v14M74 50v14" strokeWidth={3} />
      <circle cx="50" cy="15" r="10" fill="#FFF8EE" />
    </>
  ),
  chef: (
    <>
      <circle cx="30" cy="30" r="17" fill="#FFFFFF" />
      <circle cx="70" cy="30" r="17" fill="#FFFFFF" />
      <circle cx="50" cy="22" r="20" fill="#FFFFFF" />
      <rect x="25" y="34" width="50" height="30" rx="5" fill="#FFFFFF" />
      <path d="M38 48v14M50 46v16M62 48v14" strokeWidth={3} />
    </>
  ),
  cone: (
    <>
      <path d="M41 6 H59 L76 56 H24 Z" fill="#FF8C2E" />
      <path d="M34 27 H66 L71 42 H29 Z" fill="#FFF8EE" />
      <rect x="10" y="54" width="80" height="11" rx="4" fill="#C75E0B" />
    </>
  ),
  party: (
    <>
      <path d="M50 10 L77 62 H23 Z" fill="#E84A98" />
      <circle cx="44" cy="44" r="4.5" fill="#FFD147" stroke="none" />
      <circle cx="58" cy="32" r="4" fill="#3AA6FF" stroke="none" />
      <circle cx="61" cy="52" r="4" fill="#2CD18A" stroke="none" />
      <circle cx="50" cy="9" r="8" fill="#FFD147" />
    </>
  ),
  sunglasses: (
    <>
      <path d="M6 24 H94" />
      <rect x="10" y="22" width="34" height="24" rx="10" fill={INK} />
      <rect x="56" y="22" width="34" height="24" rx="10" fill={INK} />
      <path d="M16 29 l9 0M62 29 l9 0" stroke="#FFFFFF" strokeWidth={4} />
    </>
  ),
  "cat-ears": (
    <>
      <path d="M8 62 L16 8 L42 44 Z" fill="#9B7BFF" />
      <path d="M92 62 L84 8 L58 44 Z" fill="#9B7BFF" />
      <path d="M17 50 L20 24 L33 42 Z" fill="#F5AED1" strokeWidth={3} />
      <path d="M83 50 L80 24 L67 42 Z" fill="#F5AED1" strokeWidth={3} />
    </>
  ),
};

export function ToyHat({ hat, className }: { hat: ToyHatId; className?: string }) {
  if (hat === "none") return null;
  return (
    <svg
      className={className}
      viewBox="0 0 100 70"
      fill="none"
      stroke={INK}
      strokeWidth={SW}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      {HATS[hat]}
    </svg>
  );
}

export type AvatarStatus = "ready" | "thinking" | "offline" | "winner";

export interface StickerAvatarProps {
  name: string;
  imageUrl?: string | null;
  color?: ToyColorId;
  size?: number;
  /** Mini hat sticker perched on top. */
  hat?: ToyHatId;
  /** Status ring: ready (mint), thinking (spinning dashes), offline (greyed), winner (gold glow). */
  status?: AvatarStatus;
  /** Small bubble on the bottom-right (score, ✓, rank). */
  badge?: React.ReactNode;
  /** Degrees of tilt. `true` = deterministic tilt from the name. */
  tilt?: number | boolean;
  /** Show the name on a label under the sticker. */
  showName?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const STATUS_LABEL: Record<AvatarStatus, string> = {
  ready: "ready",
  thinking: "thinking",
  offline: "offline",
  winner: "winner",
};

export function StickerAvatar({
  name,
  imageUrl,
  color = "coral",
  size = 56,
  hat = "none",
  status,
  badge,
  tilt = false,
  showName = false,
  className,
  style,
}: StickerAvatarProps) {
  const ramp = TOY_RAMPS[color] ?? TOY_RAMPS.coral;
  const degrees = typeof tilt === "number" ? tilt : tilt ? (hashString(name) % 9) - 4 : 0;
  const vars: CSSVars = {
    "--_size": `${size}px`,
    "--_die": `${Math.max(3, Math.round(size * 0.075))}px`,
    "--_color": ramp[500],
    "--_color-lip": ramp[600],
    "--_tilt": `${degrees}deg`,
    ...style,
  };
  const label = status ? `${name}, ${STATUS_LABEL[status]}` : name;
  // A photo that fails to load (gone, or not served here) falls back to initials, never a broken image.
  const [failed, setFailed] = React.useState<string | null>(null);
  const photo = avatarPhoto(imageUrl, failed);
  return (
    <span className={cx("rr-avatar", className)} style={vars} data-status={status} data-hat={hat} role="img" aria-label={label}>
      <span className="rr-avatar__sticker">
        {status ? <span className="rr-avatar__ring" aria-hidden="true" /> : null}
        <span className="rr-avatar__die">
          <span className="rr-avatar__art">
            {photo ? (
              <img src={photo} alt="" draggable={false} onError={() => setFailed(photo)} />
            ) : (
              <span aria-hidden="true">{initials(name)}</span>
            )}
          </span>
        </span>
        <ToyHat hat={hat} className="rr-avatar__hat" />
        {badge != null ? <span className="rr-avatar__badge">{badge}</span> : null}
      </span>
      {showName ? <span className="rr-avatar__name">{name}</span> : null}
    </span>
  );
}

/** The photo to show: none when there is no URL or that very URL already failed to load. */
export function avatarPhoto(imageUrl: string | null | undefined, failed: string | null): string | null {
  return imageUrl && imageUrl !== failed ? imageUrl : null;
}

function initials(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || "?";
}
