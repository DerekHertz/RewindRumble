/**
 * Act 4 on `/play`. Stage 1 (D-30 Mission Control): this phone's chunky gadgets, plus the one shouted order
 * it holds — an order for a gadget on SOMEONE ELSE's phone, so you have to yell it across the room. A gadget
 * someone is shouting about wobbles ("SOMEONE NEEDS THIS!"), but its owner never sees the order text.
 * Stage 2: one huge LAUNCH 2026! mash button. Simple Mode (D-19) shows 2 gadgets and bigger everything.
 */
import { useEffect, useState } from "react";
import type { CoopOrder, CoopState } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { Gadget } from "./Gadgets";
import {
  bonusLine,
  freshOutcomes,
  fuelOf,
  gadgetInput,
  gadgetOrder,
  gadgetsForSeat,
  heldForCrew,
  heldOrder,
  isSoloOrder,
  MASH_INPUT,
  myWait,
  needYouLine,
  tankOf,
  orderLeft,
  outcomeCopy,
  OUTCOME_FLASH_MS,
  percent,
  splitOrder,
  waitingLine,
  wantedGadgetIds,
  wasForced,
  type OrderOutcome,
} from "./model";
import type { Save2026PlayProps } from "./types";
import { useOrderSeconds } from "./useOrderClock";
import "./save2026.css";

export function Save2026PlayView({ show, seatId, simpleMode, sendShow }: Save2026PlayProps) {
  const { step, coopState } = show;
  return (
    // `data-fit` (#97): Mission Control is one phone screen tall, its gadgets sharing what is left below the order.
    <section
      className="s26 s26-play"
      data-testid="save2026-play"
      data-step={step}
      data-simple={simpleMode || undefined}
      data-fit={step === "stage1_switchboard" || undefined}
    >
      {step === "intro" && (
        <div className="s26-pcard" data-testid="save2026-play-intro">
          <h2 className="s26-ptitle">MISSION CONTROL!</h2>
          <p className="s26-ptext">Your gadgets are on the way. Orders will pop up here: shout them at your family!</p>
        </div>
      )}
      {step === "stage1_switchboard" && <MissionControl state={coopState} seatId={seatId} simple={simpleMode} sendShow={sendShow} />}
      {step === "stage2_vault_launch" && <LaunchPad state={coopState} sendShow={sendShow} />}
      {step === "launched" && <Launched state={coopState} seatId={seatId} />}
    </section>
  );
}

function MissionControl({ state, seatId, simple, sendShow }: { state: CoopState; seatId: string; simple: boolean; sendShow: Save2026PlayProps["sendShow"] }) {
  const order = heldOrder(state, seatId);
  const gadgets = gadgetsForSeat(state, seatId, simple);
  const wanted = wantedGadgetIds(state, seatId);
  const fuel = fuelOf(state);
  // Gadget ids restart every visit: a reopened stage remounts the gadgets (dropping a half-done hold) and
  // every move names the visit it was made in, so the server drops one that arrives late.
  const visit = state.missionVisit ?? 0;
  const outcome = useOrderOutcome(state, seatId);
  // #95: the tank waits for every phone; this one says what it still owes, the others who they are waiting on
  // (#98: only while the server says the tank is held, and TANK FULL only once it says full).
  const full = tankOf(state) === "full";
  const mine = full ? undefined : myWait(state, seatId);
  const held = !mine && heldForCrew(state) ? waitingLine(state) : "";
  return (
    <div className="s26-pstack" data-testid="save2026-play-switchboard" data-advancing={state.advancing || undefined}>
      {outcome ? <OutcomeFlash key={outcome.n} outcome={outcome.o} /> : null}
      {full ? (
        <div className="s26-pcard s26-tankfull" data-testid="save2026-play-status">
          <h2 className="s26-ptitle">TANK FULL!</h2>
          <p className="s26-ptext">Hands off: the rocket is fuelling up for launch…</p>
        </div>
      ) : order ? (
        <OrderCard key={order.id} order={order} />
      ) : (
        <p className="s26-ptext s26-waiting" data-testid="save2026-play-status">
          No order for you right now. Watch your gadgets: if one wobbles, someone needs it!
        </p>
      )}
      <p className="s26-pfuel" aria-label={`Rocket fuel ${fuel}%`}>
        <span>Rocket fuel</span>
        <span className="s26-pfuel-bar" aria-hidden>
          <span style={{ width: `${fuel}%` }} />
        </span>
        <b className="rr-numeral">{fuel}%</b>
      </p>
      {mine ? (
        <p className="s26-needyou" data-testid="save2026-need-you" data-shout={mine.needsShout || undefined} data-work={mine.needsWork || undefined}>
          <NeedYou line={needYouLine(mine)} />
        </p>
      ) : held ? (
        <p className="s26-heldfor" data-testid="save2026-waiting-on">
          {held}
        </p>
      ) : null}
      {gadgets.length === 0 ? (
        <div className="s26-pcard" data-testid="save2026-mission-control">
          <h3 className="s26-psub">You're the Shouter</h3>
          <p className="s26-ptext">No gadgets for you. Read your orders out LOUD and point at people!</p>
        </div>
      ) : (
        <div className="s26-gadgets-fit">
          <div className="s26-gadgets" data-count={gadgets.length}>
            {gadgets.map((g) => (
            <Gadget
              key={`${visit}:${g.id}`}
              gadget={g}
              wanted={wanted.has(g.id) && !state.advancing}
              order={gadgetOrder(state, g.id)}
              onSend={(v, orderId, seq) => sendShow(gadgetInput(g, v, visit, orderId, seq))}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Diffs successive frames' `recentOrders`: when an order this phone held or owned finishes, returns it for
 * `OUTCOME_FLASH_MS` (newest first). Orders already finished when the stage (or this view) opened, or when
 * the GM reopens it as a new visit, never flash.
 */
function useOrderOutcome(state: CoopState, seatId: string): { o: OrderOutcome; n: number } | null {
  const visit = state.missionVisit ?? 0;
  const ids = (state.recentOrders ?? []).map((r) => r.id);
  const key = ids.join(",");
  const [memo, setMemo] = useState(() => ({ visit, key, seen: new Set(ids) }));
  const [outcome, setOutcome] = useState<{ o: OrderOutcome; n: number } | null>(null);
  if (memo.visit !== visit) {
    setMemo({ visit, key, seen: new Set(ids) });
    setOutcome(null);
  } else if (memo.key !== key) {
    const fresh = freshOutcomes(state.recentOrders, memo.seen, seatId)[0];
    setMemo({ visit, key, seen: new Set([...memo.seen, ...ids]) });
    if (fresh) setOutcome({ o: fresh, n: (outcome?.n ?? 0) + 1 });
  }
  useEffect(() => {
    if (!outcome) return;
    const t = setTimeout(() => setOutcome(null), OUTCOME_FLASH_MS);
    return () => clearTimeout(t);
  }, [outcome]);
  return outcome;
}

/** The big phone-wide verdict on an order this phone held or owned: NAILED IT! or FIZZLED…. */
export function OutcomeFlash({ outcome }: { outcome: OrderOutcome }) {
  const { word, line } = outcomeCopy(outcome);
  return (
    <div className="s26-outcome" data-done={outcome.done || undefined} data-testid="save2026-outcome" role="status" aria-live="assertive">
      <p className="s26-outcome-word">{word}</p>
      <p className="s26-outcome-line">{line}</p>
    </div>
  );
}

/** The shouty order this phone holds: who to yell at, what to yell, and a burning fuse. One phone: just do it. */
/** The nudge, with its "Rocket needs " lead in its own span so a short screen can keep the rest on one line (#97). */
function NeedYou({ line }: { line: string }) {
  const at = Math.max(0, line.indexOf("YOU"));
  return (
    <>
      <span className="s26-needyou-lead">{line.slice(0, at)}</span>
      {line.slice(at)}
    </>
  );
}

function OrderCard({ order }: { order: CoopOrder }) {
  const solo = isSoloOrder(order);
  const split = splitOrder(order.text ?? "");
  const who = solo ? "" : split.who;
  const what = split.what;
  const left = orderLeft(order);
  const secs = useOrderSeconds(order);
  return (
    <article
      className="s26-order"
      data-testid="save2026-order"
      data-order={order.id}
      data-urgent={secs <= 4 || undefined}
      style={{ ["--s26-fuse-left" as string]: left, ["--s26-fuse-ms" as string]: `${order.remainingMs}ms` }}
    >
      <p className="s26-order-kicker">{solo ? "DO THIS!" : "SHOUT THIS!"}</p>
      {who ? <p className="s26-order-who">{who}:</p> : null}
      <p className="s26-order-what" data-testid="save2026-order-text">
        {what}
      </p>
      <div className="s26-fuse" aria-hidden>
        <span className="s26-fuse-cord" />
      </div>
      <p className="s26-order-time rr-numeral" aria-label={`${secs} seconds left`}>
        {secs}s
      </p>
    </article>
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
