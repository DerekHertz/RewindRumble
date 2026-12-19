/**
 * /3d-kit — showcase of the locked Hybrid 2.5D Paper-Mario Visual Kit (docs/3D_ART_BIBLE.md). Two tabs: the
 * cel_01 Lobby Diorama with the physical Snap-QR-Flat morph, and the Chibi Studio (tap the hero to paper-flip
 * it; stitch a sample selfie onto its head to compare with the illustrated face). A live `gl.info.render`
 * HUD shows FPS / draw calls / triangles against the ≤ 40 calls / ≤ 25k tris budget.
 */
import { useCallback, useMemo, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Camera, Sparkles, Users } from "lucide-react";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { TOY_COLOR_IDS, TOY_RAMPS } from "@rewind-rumble/design-system";
import { MiniQr } from "../components/lobby/MiniQr";
import { HAT_LABELS } from "../lib/lobbyMath";
import { LobbyScene, StudioScene } from "../kit3d/scenes";
import { sampleSelfie } from "../kit3d/chibi/sampleSelfie";
import { cropSelfie } from "../kit3d/chibi/selfie";
import { TelemetryProbe, type TelemetrySample } from "../kit3d/Telemetry";
import {
  DEFAULT_LOOK,
  FACE_IDS,
  HAIR_COLOR_IDS,
  HAIR_COLORS,
  HAIR_STYLE_IDS,
  HAIR_STYLE_OPTIONS,
  HAT_IDS,
  POSE_IDS,
  SKIN_TONE_IDS,
  SKIN_TONES,
  type ChibiFace,
  type ChibiLook,
  type ChibiPose,
} from "../kit3d/look";
import "../kit3d/kit3d.css";

type Tab = "lobby" | "studio";
type Morph = "chaos" | "morphing" | "flat";

const BUDGET = { calls: 40, triangles: 25_000 };

function Hud({ sample }: { sample: TelemetrySample | null }) {
  const over = sample !== null && (sample.calls > BUDGET.calls || sample.triangles > BUDGET.triangles);
  return (
    <output className="k3-telemetry" data-over={over || undefined} data-testid="k3-telemetry" aria-live="off">
      <span>
        <b>{sample?.fps ?? "–"}</b> FPS
      </span>
      <span>
        <b>{sample?.calls ?? "–"}</b>/{BUDGET.calls} calls
      </span>
      <span>
        <b>{sample ? (sample.triangles / 1000).toFixed(1) : "–"}k</b>/25k tris
      </span>
    </output>
  );
}

function StageCanvas({ children, onSample }: { children: React.ReactNode; onSample: (s: TelemetrySample) => void }) {
  return (
    <Canvas
      className="k3-canvas"
      orthographic
      flat
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ position: [60, 50, 60], zoom: 36, near: 1, far: 400 }}
    >
      {children}
      <TelemetryProbe onSample={onSample} />
    </Canvas>
  );
}

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
  render,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  render?: (v: T) => React.ReactNode;
}) {
  return (
    <fieldset className="k3-field">
      <legend>{label}</legend>
      <div className="k3-chips">
        {options.map((o) => (
          <button key={o} type="button" className="k3-chip" aria-pressed={o === value} onClick={() => onChange(o)}>
            {render ? render(o) : o}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function Swatches<T extends string>({
  label,
  options,
  value,
  onChange,
  color,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  color: (v: T) => string;
}) {
  return (
    <fieldset className="k3-field">
      <legend>{label}</legend>
      <div className="k3-swatches">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            className="k3-swatch"
            aria-pressed={o === value}
            aria-label={`${label}: ${o}`}
            title={o}
            style={{ "--sw": color(o) } as React.CSSProperties}
            onClick={() => onChange(o)}
          />
        ))}
      </div>
    </fieldset>
  );
}

const FACE_LABEL: Record<ChibiFace, string> = { idle: "Chill", happy: "Happy", mischievous: "Sneaky", shocked: "Shook" };
const POSE_LABEL: Record<ChibiPose, string> = { idle: "Idle", run: "Run", jump: "Jump", toot: "Toot", yeet: "Yeet", cling: "Cling" };

function StudioPanel({
  look,
  setLook,
  pose,
  setPose,
  facing,
  setFacing,
  stitched,
  setStitched,
  photoUrl,
}: {
  look: ChibiLook;
  setLook: (l: ChibiLook) => void;
  pose: ChibiPose;
  setPose: (p: ChibiPose) => void;
  facing: 1 | -1;
  setFacing: (f: 1 | -1) => void;
  stitched: boolean;
  setStitched: (on: boolean) => void;
  photoUrl: string;
}) {
  const set = <K extends keyof ChibiLook>(k: K, v: ChibiLook[K]) => setLook({ ...look, [k]: v });
  return (
    <aside className="k3-panel" aria-label="Customize chibi">
      <h2 className="k3-panel-title">Chibi Studio</h2>
      <label className="k3-selfie-toggle">
        <img src={photoUrl} alt="Sample selfie" width={44} height={44} data-testid="k3-sample-selfie" />
        <span>
          <strong>Stitch a selfie</strong>
          <small>Sample photo on the round chibi head</small>
        </span>
        <input type="checkbox" role="switch" checked={stitched} onChange={(e) => setStitched(e.target.checked)} data-testid="k3-selfie-toggle" />
      </label>
      <Chips label="Pose" options={POSE_IDS} value={pose} onChange={setPose} render={(p) => POSE_LABEL[p]} />
      <Chips label="Face" options={FACE_IDS} value={look.face} onChange={(v) => set("face", v)} render={(f) => FACE_LABEL[f]} />
      <Chips<ToyHatId> label="Hat" options={HAT_IDS} value={look.hat} onChange={(v) => set("hat", v)} render={(h) => HAT_LABELS[h]} />
      <Swatches<ToyColorId> label="Shirt" options={TOY_COLOR_IDS} value={look.shirt} onChange={(v) => set("shirt", v)} color={(c) => TOY_RAMPS[c][500]} />
      <Swatches label="Skin" options={SKIN_TONE_IDS} value={look.skin} onChange={(v) => set("skin", v)} color={(s) => SKIN_TONES[s].base} />
      <Chips
        label="Hair"
        options={HAIR_STYLE_IDS}
        value={look.hair}
        onChange={(v) => set("hair", v)}
        render={(id) => HAIR_STYLE_OPTIONS[id].label}
      />
      <Swatches label="Hair colour" options={HAIR_COLOR_IDS} value={look.hairColor} onChange={(v) => set("hairColor", v)} color={(h) => HAIR_COLORS[h].base} />
      <div className="k3-row">
        <button type="button" className="k3-chip" aria-pressed={facing === -1} onClick={() => setFacing(-1)}>
          ← Face left
        </button>
        <button type="button" className="k3-chip" aria-pressed={facing === 1} onClick={() => setFacing(1)}>
          Face right →
        </button>
      </div>
    </aside>
  );
}

export default function Kit3d() {
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get("tab") === "studio" ? "studio" : "lobby"));
  const [snapped, setSnapped] = useState(false);
  const [morph, setMorph] = useState<Morph>("chaos");
  const [sample, setSample] = useState<TelemetrySample | null>(null);
  const [look, setLook] = useState<ChibiLook>(DEFAULT_LOOK);
  const [pose, setPose] = useState<ChibiPose>("idle");
  const [facing, setFacing] = useState<1 | -1>(1);
  const [stitched, setStitched] = useState(() => new URLSearchParams(window.location.search).get("selfie") === "1");
  const photo = useMemo(() => sampleSelfie(), []);
  const photoUrl = useMemo(() => photo.toDataURL("image/jpeg", 0.9), [photo]);
  const selfie = useMemo(() => (stitched ? cropSelfie(photo, { x: 0.5, y: 0.46, zoom: 1.78 }) : null), [stitched, photo]);
  const joinUrl = useMemo(() => `${window.location.origin}/play?room=RR26`, []);

  const onProgress = useCallback((t: number) => {
    const next: Morph = t <= 0 ? "chaos" : t >= 1 ? "flat" : "morphing";
    setMorph((m) => (m === next ? m : next));
    window.__kit3d = { ...(window.__kit3d ?? { fps: 0, calls: 0, triangles: 0, maxCalls: 0, maxTriangles: 0 }), morph: t };
  }, []);

  return (
    <div className="k3-root" data-tab={tab} data-morph={morph} data-selfie={stitched ? "stitched" : "drawn"}>
      <nav className="k3-tabs" role="tablist" aria-label="Showcase">
        <button role="tab" type="button" aria-selected={tab === "lobby"} onClick={() => setTab("lobby")}>
          Lobby Diorama
        </button>
        <button role="tab" type="button" aria-selected={tab === "studio"} onClick={() => setTab("studio")}>
          Chibi Studio
        </button>
      </nav>

      {tab === "lobby" ? (
        <>
          <StageCanvas onSample={setSample}>
            <LobbyScene joinUrl={joinUrl} snapped={snapped} onProgress={onProgress} selfie={selfie} />
          </StageCanvas>
          <div className="k3-card k3-lobby-card">
            <span className="k3-lobby-title">LOBBY</span>
            <span className="k3-lobby-count">
              <Users aria-hidden size={30} strokeWidth={2.6} />
              4/8
            </span>
          </div>
          <div className="k3-card k3-scan-card">
            <span>SCAN TO</span>
            <MiniQr text={joinUrl} size={112} label={`Scan to join: ${joinUrl}`} testId="k3-mini-qr" />
            <span>TO JOIN</span>
          </div>
          <button
            type="button"
            className="k3-snap"
            aria-pressed={snapped}
            data-testid="k3-snap"
            disabled={morph === "morphing"}
            onClick={() => setSnapped((s) => !s)}
          >
            {snapped ? <Sparkles aria-hidden size={22} strokeWidth={2.6} /> : <Camera aria-hidden size={22} strokeWidth={2.6} />}
            {snapped ? "Back to Chaos" : "Snap QR Flat"}
          </button>
        </>
      ) : (
        <>
          <StageCanvas onSample={setSample}>
            <StudioScene look={look} pose={pose} facing={facing} selfie={selfie} onFlip={() => setFacing((f) => (f === 1 ? -1 : 1))} />
          </StageCanvas>
          <StudioPanel
            look={look}
            setLook={setLook}
            pose={pose}
            setPose={setPose}
            facing={facing}
            setFacing={setFacing}
            stitched={stitched}
            setStitched={setStitched}
            photoUrl={photoUrl}
          />
          <p className="k3-studio-hint">Tap the hero to paper-flip it</p>
        </>
      )}
      <Hud sample={sample} />
    </div>
  );
}
