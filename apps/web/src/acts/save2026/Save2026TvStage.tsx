/**
 * Act 4 on `/tv`: the 2026 Time Capsule Switchboard and Gold Vault console. One cel-shaded HTML/SVG
 * panel docked top-right over the live 3D island (D-18), so the chibis stay visible and playable below.
 * No extra canvas (D-17 GPU budget).
 */
import type { CoopControl, CoopState, LobbySnapshot } from "@rewind-rumble/protocol";
import { Icons, StickerAvatar } from "@rewind-rumble/design-system";
import { bonusLine, formatControlValue, isOpenToAll, findPlayer, percent, seatName, vaultPercent, wasForced } from "./model";
import type { Save2026TvProps } from "./types";
import "./save2026.css";

export function Save2026TvStage({ show, snapshot, membersById }: Save2026TvProps) {
  const { step, coopState } = show;
  return (
    <section className="s26 s26-tv" data-testid="save2026-tv" data-step={step} aria-live="polite">
      {step === "intro" && <TvIntro />}
      {step === "stage1_switchboard" && <TvSwitchboard state={coopState} snapshot={snapshot} membersById={membersById} />}
      {step === "stage2_vault_launch" && <TvVault state={coopState} snapshot={snapshot} />}
      {step === "launched" && <TvLaunched state={coopState} snapshot={snapshot} membersById={membersById} />}
    </section>
  );
}

function StageHead({ title, stage }: { title: string; stage?: string }) {
  return (
    <header className="s26-head">
      <h2 className="s26-title">{title}</h2>
      {stage ? <span className="s26-stage-chip">{stage}</span> : null}
    </header>
  );
}

function TvIntro() {
  return (
    <div className="s26-card s26-intro" data-testid="save2026-tv-intro">
      <h2 className="s26-hero-title">
        SAVE 2026! <span>— THE TIME CAPSULE VAULT</span>
      </h2>
      <p className="s26-lede">2026 is stuck in the vault. Only the whole family can get it out.</p>
      <ol className="s26-briefing">
        <li>
          <strong>Switchboard</strong>
          <span>Your phone gets a few switches and dials. Match the targets on the board, and yell at whoever is slacking.</span>
        </li>
        <li>
          <strong>Gold Vault</strong>
          <span>Everyone mashes LAUNCH 2026! together until the vault is charged.</span>
        </li>
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stage 1
// ---------------------------------------------------------------------------

function TvSwitchboard({ state, snapshot, membersById }: { state: CoopState; snapshot: LobbySnapshot; membersById: Save2026TvProps["membersById"] }) {
  const locked = state.controls.filter((c) => c.onTarget).length;
  return (
    <div className="s26-card s26-board" data-testid="save2026-tv-switchboard">
      <StageHead title="Time Capsule Switchboard" stage="Stage 1 of 2" />
      <div className="s26-gauges">
        <ComicGauge label="Power" value={state.power} testId="save2026-power" />
        <ComicGauge label="Stability" value={state.stability} testId="save2026-stability" />
        <div className="s26-locked-count" data-testid="save2026-locked-count">
          <span className="rr-numeral">
            {locked}/{state.controls.length}
          </span>
          <small>locked</small>
        </div>
      </div>
      <ul className="s26-controls" aria-label="Switchboard controls">
        {state.controls.map((c) => (
          <ControlRow key={c.id} control={c} snapshot={snapshot} membersById={membersById} />
        ))}
      </ul>
    </div>
  );
}

function ControlRow({ control, snapshot, membersById }: { control: CoopControl; snapshot: LobbySnapshot; membersById: Save2026TvProps["membersById"] }) {
  const owner = findPlayer(snapshot, control.assignedSeatId);
  const open = isOpenToAll(control, snapshot);
  const ownerName = seatName(snapshot, control.assignedSeatId, membersById);
  return (
    <li className="s26-control" data-control={control.id} data-status={control.onTarget ? "locked" : "action"} data-kind={control.kind}>
      <span className="s26-control-label">{control.label}</span>
      <span className="s26-owner" title={open && control.assignedSeatId ? `${ownerName} left — anyone can flip it` : undefined}>
        {owner ? <StickerAvatar name={owner.name} imageUrl={owner.avatar.selfieUrl} color={owner.avatar.bodyColor} size={26} status={open ? "offline" : undefined} /> : null}
        {open ? <span className="s26-anyone">Anyone!</span> : <span className="s26-owner-name">{ownerName}</span>}
      </span>
      <span className="s26-readout" aria-label={`${control.label}: now ${formatControlValue(control.value)}, target ${formatControlValue(control.target)}`}>
        <span className="s26-now rr-numeral">{formatControlValue(control.value)}</span>
        <span className="s26-arrow" aria-hidden>
          →
        </span>
        <span className="s26-target rr-numeral">{formatControlValue(control.target)}</span>
      </span>
      <span className="s26-status">
        {control.onTarget ? <Icons.Check size={18} /> : <Icons.Alert size={18} />}
        {control.onTarget ? "LOCKED" : "NEEDS ACTION"}
      </span>
    </li>
  );
}

const GAUGE_R = 46;

/** Half-moon comic gauge: ink rim, paper track, zone-colored fill and a needle. */
function ComicGauge({ label, value, testId }: { label: string; value: number; testId: string }) {
  const v = percent(value, 100);
  const zone = v >= 80 ? "good" : v >= 40 ? "warm" : "low";
  const arc = `M ${60 - GAUGE_R} 60 A ${GAUGE_R} ${GAUGE_R} 0 0 1 ${60 + GAUGE_R} 60`;
  return (
    <figure className="s26-gauge" data-zone={zone} data-testid={testId} data-value={v}>
      <svg viewBox="0 0 120 70" role="img" aria-label={`${label} ${v}%`}>
        <path d={arc} className="s26-gauge-rim" pathLength={100} />
        <path d={arc} className="s26-gauge-track" pathLength={100} />
        <path d={arc} className="s26-gauge-fill" pathLength={100} strokeDasharray={`${v} 100`} />
        {[0, 25, 50, 75, 100].map((t) => {
          const a = Math.PI * (1 - t / 100);
          return <line key={t} className="s26-gauge-tick" x1={60 + Math.cos(a) * 30} y1={60 - Math.sin(a) * 30} x2={60 + Math.cos(a) * 36} y2={60 - Math.sin(a) * 36} />;
        })}
        <g className="s26-gauge-needle" style={{ transform: `rotate(${(v / 100) * 180 - 90}deg)` }}>
          <path d="M 57 60 L 60 24 L 63 60 Z" />
        </g>
        <circle cx={60} cy={60} r={7} className="s26-gauge-hub" />
      </svg>
      <figcaption>
        <span>{label}</span>
        <b className="rr-numeral">{v}%</b>
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Stage 2
// ---------------------------------------------------------------------------

function TvVault({ state, snapshot }: { state: CoopState; snapshot: LobbySnapshot }) {
  const pct = vaultPercent(state);
  const lit = new Set(state.contributorSeatIds);
  const crew = snapshot.players.filter((p) => p.connected || lit.has(p.memberId));
  return (
    <div className="s26-card s26-vault" data-testid="save2026-tv-vault" data-charged={state.vaultCharged || undefined}>
      <StageHead title="2026 Gold Vault" stage="Stage 2 of 2" />
      <div className="s26-vault-body">
        <VaultDoor pct={pct} charged={state.vaultCharged} />
        <div className="s26-vault-side">
          <p className="s26-vault-count" data-testid="save2026-vault-charge">
            <b className="rr-numeral">{state.vaultCharge}</b>
            <span className="rr-numeral">/ {state.vaultTarget}</span>
          </p>
          <div className="s26-charge-bar" role="progressbar" aria-label="Vault charge" aria-valuemin={0} aria-valuemax={state.vaultTarget} aria-valuenow={state.vaultCharge}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="s26-vault-call">{state.vaultCharged ? "VAULT CHARGED! Stand by for liftoff…" : "Everyone mash LAUNCH 2026!"}</p>
          <ul className="s26-crew" aria-label="Mission crew">
            {crew.map((p) => (
              <li key={p.memberId} data-lit={lit.has(p.memberId) || undefined} data-member={p.memberId}>
                <StickerAvatar name={p.name} imageUrl={p.avatar.selfieUrl} color={p.avatar.bodyColor} hat={p.avatar.hat} size={32} />
                <span>{p.name}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

/** The vault door: ink rim, cream door, gold wheel that turns as the charge ring fills. */
function VaultDoor({ pct, charged }: { pct: number; charged: boolean }) {
  return (
    <svg className="s26-door" viewBox="0 0 200 200" aria-hidden data-charged={charged || undefined}>
      <circle cx={100} cy={100} r={92} className="s26-door-rim" />
      <circle cx={100} cy={100} r={80} className="s26-door-ring-track" pathLength={100} />
      <circle cx={100} cy={100} r={80} className="s26-door-ring" pathLength={100} strokeDasharray={`${pct} 100`} transform="rotate(-90 100 100)" />
      <circle cx={100} cy={100} r={64} className="s26-door-face" />
      <g className="s26-wheel" style={{ transform: `rotate(${pct * 3.6}deg)` }}>
        {[0, 60, 120, 180, 240, 300].map((a) => (
          <g key={a} transform={`rotate(${a} 100 100)`}>
            <line x1={100} y1={100} x2={100} y2={50} />
            <circle cx={100} cy={46} r={7} />
          </g>
        ))}
        <circle cx={100} cy={100} r={26} className="s26-wheel-rim" />
        <circle cx={100} cy={100} r={11} />
      </g>
      <text x={100} y={150} className="s26-door-year">
        2026
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Launched
// ---------------------------------------------------------------------------

function TvLaunched({ state, snapshot, membersById }: { state: CoopState; snapshot: LobbySnapshot; membersById: Save2026TvProps["membersById"] }) {
  const forced = wasForced(state);
  return (
    <div className="s26-card s26-launched" data-testid="save2026-tv-launched" data-forced={forced || undefined}>
      <h2 className="s26-hero-title s26-saved">2026 SAVED! 🚀</h2>
      {state.contributorSeatIds.length > 0 ? (
        <p className="s26-bonus" data-testid="save2026-team-bonus">
          {bonusLine(state)}
        </p>
      ) : null}
      {forced ? (
        <p className="s26-forced" data-testid="save2026-forced">
          {state.switchboardForced && state.launchForced
            ? "The Game Master hot-wired the switchboard AND kicked the vault open. Half bonus, full drama."
            : state.launchForced
              ? "The Game Master gave the vault a little nudge. Half bonus, zero shame."
              : "The Game Master hot-wired the switchboard. Half bonus, full drama."}
        </p>
      ) : null}
      {state.contributorSeatIds.length > 0 ? (
        <ul className="s26-roster" aria-label="2026 was saved by">
          {state.contributorSeatIds.map((id) => {
            const p = findPlayer(snapshot, id);
            const name = seatName(snapshot, id, membersById);
            return (
              <li key={id} data-member={id}>
                <StickerAvatar name={name} imageUrl={p?.avatar.selfieUrl} color={p?.avatar.bodyColor} hat={p?.avatar.hat} size={36} />
                <span>{name}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="s26-lede">Saved by sheer Game Master willpower.</p>
      )}
    </div>
  );
}
