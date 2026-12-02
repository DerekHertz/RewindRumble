import React from "react";
import {
  LIPS,
  MOTION,
  NEUTRALS,
  RADII,
  SPACE,
  TOY_COLORS,
  TOY_COLOR_IDS,
  TOY_RAMPS,
  TYPE_ROLES,
  ToyBadge,
  ToyCard,
  type RampStop,
} from "../index";
import { contrast, contrastGrade } from "./demo";

const STOPS: RampStop[] = [50, 100, 200, 300, 500, 600, 800];

export function Palette() {
  return (
    <>
      <div className="g-grid g-grid--palette">
        {TOY_COLOR_IDS.map((id) => {
          const ramp = TOY_RAMPS[id];
          const ratio = contrast(NEUTRALS.ink, ramp[500]);
          return (
            <ToyCard key={id} accent={id} padding="sm" title={TOY_COLORS[id].label}>
              <div className="g-ramp">
                {STOPS.map((stop) => (
                  <div
                    key={stop}
                    className="g-ramp__chip"
                    data-base={stop === 500 || undefined}
                    style={{ background: ramp[stop], color: stop >= 600 ? "#FFF8EE" : NEUTRALS.ink }}
                    title={`--rr-${id}-${stop}: ${ramp[stop]}`}
                  >
                    <span>{stop}</span>
                  </div>
                ))}
              </div>
              <div className="g-row g-row--between g-small">
                <code>{ramp[500]}</code>
                <ToyBadge size="sm" appearance="soft" variant={ratio >= 4.5 ? "mint" : "coral"}>
                  ink label {ratio.toFixed(1)}:1 · {contrastGrade(ratio)}
                </ToyBadge>
              </div>
            </ToyCard>
          );
        })}
      </div>

      <div className="g-grid g-grid--2" style={{ marginTop: 32 }}>
        <ToyCard title="Paper (phones & daytime)" padding="sm">
          <div className="g-ramp">
            {Object.entries(NEUTRALS.paper).map(([k, v]) => (
              <div key={k} className="g-ramp__chip" style={{ background: v }}>
                <span>{k}</span>
              </div>
            ))}
            <div className="g-ramp__chip" style={{ background: NEUTRALS.ink, color: "#FFF8EE" }}>
              <span>ink</span>
            </div>
          </div>
          <p className="g-small g-muted">
            Plum ink on paper: {contrast(NEUTRALS.ink, NEUTRALS.paper[100]).toFixed(1)}:1 · muted ink:{" "}
            {contrast(NEUTRALS.inkMuted, NEUTRALS.paper[100]).toFixed(1)}:1
          </p>
        </ToyCard>
        <ToyCard title="Twilight (TV stage)" tone="stage" accent="lavender" padding="sm">
          <div className="g-ramp" style={{ gridTemplateColumns: "repeat(6, 1fr)" }}>
            {Object.entries(NEUTRALS.twilight).map(([k, v]) => (
              <div key={k} className="g-ramp__chip" style={{ background: v, color: Number(k) >= 600 ? "#FFF8EE" : NEUTRALS.ink }}>
                <span>{k}</span>
              </div>
            ))}
          </div>
          <p className="g-small" style={{ color: NEUTRALS.twilight[300] }}>
            Cream on twilight: {contrast(NEUTRALS.paper[100], NEUTRALS.twilight[900]).toFixed(1)}:1 · muted:{" "}
            {contrast(NEUTRALS.twilight[300], NEUTRALS.twilight[900]).toFixed(1)}:1
          </p>
        </ToyCard>
      </div>
    </>
  );
}

const SAMPLE: Record<keyof typeof TYPE_ROLES, string> = {
  hero: "Rewind Rumble!",
  display1: "Who said it?",
  display2: "Round 3 of 10",
  title1: "Most voice notes",
  title2: "Grandma Jo is on fire",
  title3: "Pick the family member",
  bodyLg: "Tap the person you think sent this message.",
  body: "Everyone answers on their phone. The TV shows the results together.",
  label: "LOCK IN ANSWER",
  caption: "Sent March 14 · 11:42 pm",
};

export function Typography() {
  return (
    <ToyCard padding="lg">
      <div className="g-type">
        {(Object.keys(TYPE_ROLES) as Array<keyof typeof TYPE_ROLES>).map((role) => {
          const r = TYPE_ROLES[role];
          return (
            <div key={role} className="g-type__row">
              <div className="g-type__meta">
                <code>.{r.className}</code>
                <span className="g-muted g-small">
                  {r.size}px · {r.weight} · {r.family === "display" ? "Fredoka" : "Nunito"}
                </span>
              </div>
              <div className={r.className}>{SAMPLE[role]}</div>
            </div>
          );
        })}
      </div>
    </ToyCard>
  );
}

const EASES = Object.entries(MOTION.ease) as Array<[keyof typeof MOTION.ease, string]>;

export function ShapeAndMotion() {
  const [run, setRun] = React.useState(false);
  return (
    <div className="g-grid g-grid--2">
      <ToyCard title="Radii" padding="sm">
        <div className="g-row g-wrap">
          {Object.entries(RADII)
            .filter(([k]) => k !== "pill")
            .map(([k, v]) => (
              <div key={k} className="g-radius" style={{ borderRadius: v }}>
                <span>{k}</span>
                <span className="g-muted">{v}px</span>
              </div>
            ))}
          <div className="g-radius" style={{ borderRadius: 999, width: 120 }}>
            <span>pill</span>
          </div>
        </div>
      </ToyCard>
      <ToyCard title="Lips (physical depth)" padding="sm">
        <div className="g-row g-wrap" style={{ alignItems: "flex-end" }}>
          {Object.entries(LIPS).map(([k, v]) => (
            <div key={k} className="g-lip" style={{ boxShadow: `0 ${v}px 0 #1F1D36` }}>
              <span>{k}</span>
              <span className="g-muted">{v}px</span>
            </div>
          ))}
        </div>
      </ToyCard>
      <ToyCard title="Spacing (4px grid)" padding="sm">
        <div className="g-spacing">
          {Object.entries(SPACE)
            .filter(([k]) => k !== "0")
            .map(([k, v]) => (
              <div key={k} className="g-spacing__row">
                <code>space-{k}</code>
                <span className="g-spacing__bar" style={{ width: v }} />
                <span className="g-muted g-small">{v}px</span>
              </div>
            ))}
        </div>
      </ToyCard>
      <ToyCard title="Motion curves" padding="sm">
        <p className="g-small g-muted" style={{ marginTop: 0 }}>
          Tap to race. Spring = button release, press = squish down.
        </p>
        <button type="button" className="g-motion" onClick={() => setRun((r) => !r)} aria-label="Run motion demo">
          {EASES.map(([name, curve]) => (
            <div key={name} className="g-motion__lane">
              <code>{name}</code>
              <div className="g-motion__track">
                <span
                  className="g-motion__ball"
                  style={{
                    transform: run ? "translateX(calc(100cqw - 32px))" : "none",
                    transition: `transform ${MOTION.duration.celebrate}ms ${curve}`,
                  }}
                />
              </div>
            </div>
          ))}
        </button>
      </ToyCard>
    </div>
  );
}
