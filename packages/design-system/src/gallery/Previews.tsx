import React from "react";
import {
  ArcadeButton,
  ArcadeProgressBar,
  ChoiceGrid,
  IsometricStageSurface,
  MuteToggle,
  SFX_LIBRARY,
  StickerAvatar,
  ToastBanner,
  ToyBadge,
  ToyCard,
  useArcadeSfx,
  VARIANT_CYCLE,
  type AvatarStatus,
} from "../index";
import { FAMILY } from "./demo";

/** Phone controller mock at real iPhone width. */
export function PhonePreview() {
  const [pick, setPick] = React.useState<string | null>(null);
  const [locked, setLocked] = React.useState(false);
  const me = FAMILY[0]!;
  return (
    <div className="g-phone">
      <div className="g-phone__screen" data-rr-theme="paper">
        <div className="g-phone__notch" aria-hidden="true" />
        <header className="g-phone__head">
          <StickerAvatar name={me.name} color={me.color} hat={me.hat} size={48} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="rr-caption">Round 3 of 10</div>
            <ArcadeProgressBar value={3} max={10} segments={10} size="sm" variant="lavender" striped={false} />
          </div>
          <ToyBadge variant="sunbeam" size="lg">
            1,240
          </ToyBadge>
        </header>
        <div className="g-phone__body">
          {locked ? (
            <ToastBanner tone="success" title="Locked in!" description="Look at the TV for the reveal." />
          ) : null}
          <h2 className="rr-title-2" style={{ margin: "4px 0 0" }}>
            Who sent “bring the good tupperware back”?
          </h2>
          <ChoiceGrid
            options={FAMILY.map((p) => ({ id: p.id, label: p.name }))}
            value={pick}
            onChange={setPick}
            locked={locked}
            label="Family members"
          />
        </div>
        <footer className="g-phone__foot">
          <ArcadeButton
            fullWidth
            size="xl"
            variant={locked ? "neutral" : "mint"}
            disabled={!pick}
            sfx={locked ? "click" : "success"}
            onClick={() => setLocked((l) => !l)}
          >
            {locked ? "Undo" : pick ? "Lock it in!" : "Pick someone"}
          </ArcadeButton>
        </footer>
      </div>
    </div>
  );
}

/** Renders a 1920×1080 canvas scaled to the container width. */
function ScaledFrame({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.5);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setScale(entry!.contentRect.width / 1920));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="g-tv">
      <div className="g-tv__canvas" style={{ transform: `scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}

const TV_STATUS: AvatarStatus[] = ["ready", "ready", "thinking", "ready", "thinking", "ready", "offline", "thinking", "ready", "ready"];

export function TvPreview() {
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    const id = window.setInterval(() => setTick((t) => (t + 1) % 200), 100);
    return () => window.clearInterval(id);
  }, []);
  const left = 1 - tick / 200;
  const readyCount = TV_STATUS.filter((s) => s === "ready").length;
  return (
    <ScaledFrame>
      <IsometricStageSurface fill>
        <div className="g-tv__layout">
          <div className="g-tv__top">
            <ToyBadge size="lg" variant="lavender">
              Round 3 · Who said it?
            </ToyBadge>
            <ToyBadge size="lg" sticker variant="sunbeam">
              {readyCount} / 10 locked in
            </ToyBadge>
          </div>
          <ToyCard tone="paper" accent="coral" padding="lg" className="g-tv__quote">
            <div className="rr-caption" style={{ fontSize: 22 }}>
              Family group chat · March 14, 11:42 pm
            </div>
            <div className="g-tv__quote-text">“bring the good tupperware back”</div>
          </ToyCard>
          <div className="g-tv__players">
            {FAMILY.map((p, i) => (
              <StickerAvatar key={p.id} name={p.name} color={p.color} hat={p.hat} size={112} status={TV_STATUS[i]} tilt showName />
            ))}
          </div>
          <ArcadeProgressBar size="lg" value={left} max={1} warnBelow={0.25} variant="sunbeam" label="Time left" valueLabel={`${Math.ceil(left * 20)}s`} />
        </div>
      </IsometricStageSurface>
    </ScaledFrame>
  );
}

export function Soundboard() {
  const { play, volume, setVolume, muted } = useArcadeSfx();
  return (
    <div className="g-stack">
      <ToyCard padding="lg">
        <div className="g-row g-wrap g-row--between">
          <div className="g-row">
            <MuteToggle showLabel />
            <label className="g-volume">
              <span className="rr-label">Volume</span>
              <input
                className="rr-slider"
                data-variant="sunbeam"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                style={{ "--_pct": `${volume * 100}%` } as React.CSSProperties}
                onChange={(e) => setVolume(Number(e.target.value))}
                onPointerUp={() => play("click")}
              />
            </label>
          </div>
          <span className="g-small g-muted">
            {muted ? "Muted — sounds won't play." : "All synthesized live with Web Audio. Zero files."}
          </span>
        </div>
      </ToyCard>
      <div className="g-grid g-grid--sfx">
        {SFX_LIBRARY.map((s, i) => (
          <div key={s.name} className="g-sfx">
            <ArcadeButton fullWidth size="xl" variant={VARIANT_CYCLE[i % VARIANT_CYCLE.length]} sfx={s.name}>
              {s.label}
            </ArcadeButton>
            <div className="g-small">
              <code>{s.name}</code> <span className="g-muted">· {s.use}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
