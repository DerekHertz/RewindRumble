/**
 * Act 4 on `/play`. Stage 1: this phone's switches (one giant tap) and dials (giant − / + steppers,
 * never a slider), plus any control whose owner left. Stage 2: one huge LAUNCH 2026! mash button.
 * Simple Mode (D-19) grows every target to ≥ 112px and spells out the next move in plain English.
 */
import { useState } from "react";
import type { CoopControl, CoopState } from "@rewind-rumble/protocol";
import { ArcadeButton, Icons } from "@rewind-rumble/design-system";
import {
  clampDial,
  controlsForSeat,
  dialInput,
  DIAL_MAX,
  DIAL_MIN,
  formatControlValue,
  instructionFor,
  MASH_INPUT,
  percent,
  switchInput,
  teamBonus,
  wasForced,
  type ControlValue,
} from "./model";
import type { Save2026PlayProps } from "./types";
import "./save2026.css";

/**
 * A value this phone just sent, shown until the server's next `show-state` moves the control. Keyed
 * to the server value it was based on, so a stale guess falls away as soon as anyone changes it.
 */
interface Pending {
  base: ControlValue;
  value: ControlValue;
}

export function Save2026PlayView({ show, snapshot, seatId, simpleMode, sendShow }: Save2026PlayProps) {
  const { step, coopState } = show;
  return (
    <section className="s26 s26-play" data-testid="save2026-play" data-step={step} data-simple={simpleMode || undefined}>
      {step === "intro" && (
        <div className="s26-pcard" data-testid="save2026-play-intro">
          <h2 className="s26-ptitle">SAVE 2026!</h2>
          <p className="s26-ptext">Your switches and dials are on the way. Eyes on the TV!</p>
        </div>
      )}
      {step === "stage1_switchboard" && <Switchboard state={coopState} snapshot={snapshot} seatId={seatId} sendShow={sendShow} />}
      {step === "stage2_vault_launch" && <LaunchPad state={coopState} sendShow={sendShow} />}
      {step === "launched" && <Launched state={coopState} seatId={seatId} />}
    </section>
  );
}

function Switchboard({ state, snapshot, seatId, sendShow }: Pick<Save2026PlayProps, "snapshot" | "seatId" | "sendShow"> & { state: CoopState }) {
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const { mine, help } = controlsForSeat(state.controls, seatId, snapshot);

  const valueOf = (c: CoopControl): ControlValue => {
    const p = pending[c.id];
    return p && p.base === c.value ? p.value : c.value;
  };
  const set = (c: CoopControl, value: ControlValue) => {
    setPending((prev) => ({ ...prev, [c.id]: { base: c.value, value } }));
    sendShow(typeof value === "boolean" ? switchInput(c, value) : dialInput(c, value));
  };
  const card = (c: CoopControl) => <ControlCard key={c.id} control={c} value={valueOf(c)} onSet={(v) => set(c, v)} />;

  const allMineDone = mine.length > 0 && mine.every((c) => valueOf(c) === c.target);
  return (
    <div className="s26-pstack" data-testid="save2026-play-switchboard">
      <header className="s26-phead">
        <h2 className="s26-ptitle">Your Switchboard</h2>
        <p className="s26-ptext">{allMineDone ? "All yours are set! Now boss everyone else around." : "Match every TARGET. Yell at your family!"}</p>
        <p className="s26-meters" aria-label="Team progress">
          <span>
            Power <b className="rr-numeral">{state.power}%</b>
          </span>
          <span>
            Stability <b className="rr-numeral">{state.stability}%</b>
          </span>
        </p>
      </header>
      {mine.length === 0 && help.length === 0 ? (
        <div className="s26-pcard" data-testid="save2026-mission-control">
          <h3 className="s26-psub">You're Mission Control</h3>
          <p className="s26-ptext">No switches for you. Read the TV board and tell everyone what to flip!</p>
        </div>
      ) : null}
      {mine.map(card)}
      {help.length > 0 ? (
        <>
          <h3 className="s26-psub s26-help-head" data-testid="save2026-help-head">
            Help out — nobody's on these
          </h3>
          {help.map(card)}
        </>
      ) : null}
    </div>
  );
}

function ControlCard({ control, value, onSet }: { control: CoopControl; value: ControlValue; onSet: (v: ControlValue) => void }) {
  const onTarget = value === control.target;
  const target = formatControlValue(control.target);
  return (
    <article className="s26-ctl" data-testid={`save2026-ctl-${control.id}`} data-kind={control.kind} data-on-target={onTarget || undefined}>
      <div className="s26-ctl-head">
        <h3 className="s26-ctl-label">{control.label}</h3>
        <span className="s26-ctl-target">Target: {target}</span>
      </div>
      {typeof control.target === "boolean" ? (
        <ArcadeButton
          role="switch"
          aria-checked={value === true}
          aria-label={`${control.label} switch`}
          variant={value === true ? "sky" : "neutral"}
          size="xl"
          fullWidth
          className="s26-toggle"
          data-on={value === true || undefined}
          icon={
            <span className="s26-toggle-art" aria-hidden>
              <span className="s26-toggle-knob" />
            </span>
          }
          onClick={() => onSet(value !== true)}
        >
          {formatControlValue(value === true)}
        </ArcadeButton>
      ) : (
        <Dial control={control} value={typeof value === "number" ? value : DIAL_MIN} onSet={onSet} />
      )}
      <p className="s26-ctl-hint" data-testid={`save2026-hint-${control.id}`}>
        {onTarget ? (
          <>
            <Icons.Check size={26} /> ON TARGET!
          </>
        ) : (
          instructionFor(control, value)
        )}
      </p>
    </article>
  );
}

function Dial({ control, value, onSet }: { control: CoopControl; value: number; onSet: (v: number) => void }) {
  const step = (dir: 1 | -1) => {
    const next = clampDial(value + dir);
    if (next !== value) onSet(next);
  };
  return (
    <div className="s26-dial">
      <div className="s26-dial-row">
        <ArcadeButton size="xl" variant="sky" className="s26-step" aria-label={`Turn ${control.label} down`} disabled={value <= DIAL_MIN} onClick={() => step(-1)}>
          <Icons.Minus size={44} />
        </ArcadeButton>
        <output className="s26-dial-value rr-numeral" aria-live="polite" aria-label={`${control.label} is at ${value}`}>
          {value}
        </output>
        <ArcadeButton size="xl" variant="sky" className="s26-step" aria-label={`Turn ${control.label} up`} disabled={value >= DIAL_MAX} onClick={() => step(1)}>
          <Icons.Plus size={44} />
        </ArcadeButton>
      </div>
      <ol className="s26-pips" aria-hidden>
        {Array.from({ length: DIAL_MAX - DIAL_MIN + 1 }, (_, i) => (
          <li key={i} data-fill={i <= value || undefined} data-target={i === control.target || undefined} />
        ))}
      </ol>
    </div>
  );
}

function LaunchPad({ state, sendShow }: { state: CoopState; sendShow: Save2026PlayProps["sendShow"] }) {
  const [taps, setTaps] = useState(0);
  const charged = state.vaultCharged;
  const mash = () => {
    if (charged) return;
    sendShow(MASH_INPUT);
    setTaps((n) => n + 1);
  };
  return (
    <div className="s26-pstack" data-testid="save2026-play-vault">
      <header className="s26-phead">
        <h2 className="s26-ptitle">{charged ? "Vault charged!" : "Mash together!"}</h2>
        <p className="s26-ptext">{charged ? "Hands off — the Game Master pulls the lever." : "Everyone tap LAUNCH 2026! as fast as you can."}</p>
      </header>
      <ArcadeButton variant={charged ? "mint" : "coral"} size="xl" fullWidth className="s26-launch" data-testid="save2026-launch" locked={charged} onClick={mash}>
        {charged ? "CHARGED!" : "🚀 LAUNCH 2026!"}
        {taps > 0 && !charged ? (
          <span key={taps} className="s26-launch-pop" aria-hidden>
            +1
          </span>
        ) : null}
      </ArcadeButton>
      <div className="s26-pcharge">
        <p className="s26-pcharge-head">
          <span>Vault charge</span>
          <b className="rr-numeral" data-testid="save2026-play-charge">
            {state.vaultCharge} / {state.vaultTarget}
          </b>
        </p>
        <div className="s26-charge-bar" data-charged={charged || undefined} role="progressbar" aria-label="Vault charge" aria-valuemin={0} aria-valuemax={state.vaultTarget} aria-valuenow={state.vaultCharge}>
          <span style={{ width: `${percent(state.vaultCharge, state.vaultTarget)}%` }} />
        </div>
      </div>
      <p className="s26-ptext s26-taps" data-testid="save2026-my-taps">
        Your mashes: <b className="rr-numeral">{taps}</b>
      </p>
    </div>
  );
}

function Launched({ state, seatId }: { state: CoopState; seatId: string }) {
  const helped = state.contributorSeatIds.includes(seatId);
  return (
    <div className="s26-pcard s26-psaved" data-testid="save2026-play-launched">
      <h2 className="s26-ptitle">2026 SAVED! 🚀</h2>
      <p className="s26-ptext">
        {helped ? (
          <>
            You helped! <b className="rr-numeral">+{teamBonus(state)}</b> team bonus.
          </>
        ) : (
          "Saved by the family. Mash harder next year!"
        )}
      </p>
      {wasForced(state) ? <p className="s26-ptext s26-pforced">The Game Master gave it a little shove. Still counts.</p> : null}
    </div>
  );
}
