/**
 * Act 4 on `/play`. Stage 1 (#112 Sync Squads): this phone's ONE big control (pull, tap, spin or hold) and
 * the line naming its squad, nothing else; the TV calls the task and the squad does it together. Stage 2: one
 * huge LAUNCH 2026! mash button. Simple Mode (D-19) makes the control bigger and gets the squad a longer window.
 */
import { useState } from "react";
import type { CoopSquad, CoopState, LobbySnapshot } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { SquadControl } from "./Controls";
import {
  ACTED_LABEL,
  bonusLine,
  canPress,
  CONTROL_LABEL,
  faceFor,
  INTRO_LINE,
  INTRO_PICTURE,
  MASH_INPUT,
  mySquad,
  percent,
  pressKey,
  SPUTTER_LABEL,
  squadInput,
  SUCCESS_LABEL,
  tankOf,
  wasForced,
  windowFraction,
} from "./model";
import type { Save2026PlayProps } from "./types";
import "./save2026.css";

export function Save2026PlayView({ show, snapshot, seatId, simpleMode, sendShow }: Save2026PlayProps) {
  const { step, coopState } = show;
  return (
    // `data-fit` (#97): stage 1 is one phone screen tall, the control taking what the squad line leaves.
    <section
      className="s26 s26-play"
      data-testid="save2026-play"
      data-step={step}
      data-simple={simpleMode || undefined}
      data-fit={step === "stage1_switchboard" || undefined}
    >
      {step === "intro" && (
        <div className="s26-pcard" data-testid="save2026-play-intro">
          <h2 className="s26-ptitle">SYNC SQUADS!</h2>
          <p className="s26-ptext">{INTRO_LINE}</p>
          <p className="s26-intro-pic" aria-hidden>
            {INTRO_PICTURE}
          </p>
        </div>
      )}
      {step === "stage1_switchboard" && <SquadPhone state={coopState} snapshot={snapshot} seatId={seatId} sendShow={sendShow} />}
      {step === "stage2_vault_launch" && <LaunchPad state={coopState} sendShow={sendShow} />}
      {step === "launched" && <Launched state={coopState} seatId={seatId} />}
    </section>
  );
}

function SquadPhone({ state, snapshot, seatId, sendShow }: { state: CoopState; snapshot: LobbySnapshot; seatId: string; sendShow: Save2026PlayProps["sendShow"] }) {
  // The `pressKey` this phone last sent for, so a second press can't go out before the server's frame says it acted.
  const [sent, setSent] = useState<string | null>(null);
  const visit = state.missionVisit;
  if (tankOf(state) === "full") {
    return (
      <div className="s26-pcard s26-tankfull" data-testid="save2026-play-status">
        <h2 className="s26-ptitle">TANK FULL!</h2>
        <p className="s26-ptext">Hands off: the rocket is fuelling up for launch…</p>
      </div>
    );
  }
  const squad = mySquad(state, seatId);
  if (!squad) {
    return (
      <div className="s26-pcard s26-watch" data-testid="save2026-play-watch">
        <p className="s26-watch-eyes" aria-hidden>
          👀
        </p>
        <p className="s26-ptext">Watch the TV: your squad is coming!</p>
      </div>
    );
  }
  const key = pressKey(visit, squad);
  const acted = squad.members.some((m) => m.seatId === seatId && m.acted) || sent === key;
  const live = canPress(squad, seatId, visit, sent);
  const label = squad.phase === "sputter" ? SPUTTER_LABEL : squad.phase === "success" ? SUCCESS_LABEL : acted ? ACTED_LABEL : CONTROL_LABEL[squad.control];
  const fire = () => {
    if (!canPress(squad, seatId, visit, sent)) return;
    if (sendShow(squadInput(squad, visit)) === false) return;
    setSent(key);
  };
  return (
    <div className="s26-pstack s26-squadphone" data-testid="save2026-play-switchboard" data-phase={squad.phase}>
      <SquadLine squad={squad} snapshot={snapshot} seatId={seatId} />
      <WindowBar squad={squad} />
      {/* A fresh control per attempt: a retry after a sputter starts from a clean toy. */}
      <SquadControl key={key} kind={squad.control} label={label} live={live} phase={squad.phase} acted={acted} onFire={fire} />
    </div>
  );
}

/** "Your squad: 🐸 Aunt Ann + 🦊 Grandpa Bob", each face lighting up once that member acted. */
function SquadLine({ squad, snapshot, seatId }: { squad: CoopSquad; snapshot: LobbySnapshot; seatId: string }) {
  return (
    <p className="s26-squadline" data-testid="save2026-squad-line">
      <span className="s26-squadline-lead">Your squad:</span>{" "}
      {squad.members.map((m, i) => (
        <span key={m.seatId} className="s26-squadmate" data-acted={m.acted || undefined} data-me={m.seatId === seatId || undefined}>
          {i > 0 ? "+ " : ""}
          <b aria-hidden>{faceFor(m.seatId, snapshot.players)}</b>{"\u00a0"}
          {m.name}{" "}
        </span>
      ))}
    </p>
  );
}

/** Once a member acted, the time the rest still have, draining (no words: the TV says it). */
function WindowBar({ squad }: { squad: CoopSquad }) {
  const left = squad.phase === "open" ? windowFraction(squad) : null;
  return (
    <span className="s26-pwindow" aria-hidden data-on={left !== null || undefined}>
      {left !== null ? <i key={squad.windowLeftMs} style={{ ["--s26-left" as string]: left, ["--s26-ms" as string]: `${squad.windowLeftMs}ms` }} /> : null}
    </span>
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
        <p className="s26-ptext">{charged ? "Hands off — liftoff in a second!" : "Everyone tap LAUNCH 2026! as fast as you can."}</p>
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
        {helped ? `You helped! ${bonusLine(state)}` : "Saved by the family. Mash harder next year!"}
      </p>
      {wasForced(state) ? <p className="s26-ptext s26-pforced">The Game Master gave it a little shove. Still counts.</p> : null}
    </div>
  );
}
