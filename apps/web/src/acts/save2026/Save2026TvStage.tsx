/**
 * Act 4 on `/tv`: D-30 Mission Control (fuel tank, who is shouting at whom, a ticker; never the order text)
 * and the Gold Vault console. One cel-shaded HTML/SVG
 * panel docked top-right over the live 3D island (D-18), so the chibis stay visible and playable below.
 * No extra canvas (D-17 GPU budget).
 */
import { useEffect, useRef } from "react";
import type { CoopOrder, CoopState, LobbySnapshot } from "@rewind-rumble/protocol";
import { StickerAvatar, useArcadeSfx } from "@rewind-rumble/design-system";
import { bonusLine, findPlayer, fuelOf, missHonkDue, orderLeft, ordersOf, seatName, tankOf, tickerLine, vaultPercent, waitingLine, wasForced } from "./model";
import type { Save2026TvProps } from "./types";
import { useOrderSeconds } from "./useOrderClock";
import "./save2026.css";

export function Save2026TvStage({ show, snapshot, membersById }: Save2026TvProps) {
  const { step, coopState } = show;
  return (
    <section className="s26 s26-tv" data-testid="save2026-tv" data-step={step} aria-live="polite">
      {step === "intro" && <TvIntro />}
      {step === "stage1_switchboard" && <TvMissionControl state={coopState} snapshot={snapshot} membersById={membersById} />}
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
        SAVE 2026! <span>— MISSION CONTROL</span>
      </h2>
      <p className="s26-lede">2026 is stuck in a time capsule. Fuel the rocket and blast it out, together.</p>
      <ol className="s26-briefing">
        <li>
          <strong>Shouted Orders</strong>
          <span>Every phone gets silly gadgets, and orders for gadgets on OTHER phones. Read yours out LOUD before the fuse burns down!</span>
        </li>
        <li>
          <strong>Gold Vault</strong>
          <span>Tank full? Everyone mashes LAUNCH 2026! together and the rocket blasts off.</span>
        </li>
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stage 1: Mission Control (D-30)
// ---------------------------------------------------------------------------

/** Plays a cheer for every finished order and a (throttled) honk for fizzles (new counts only, never on mount). */
function useOrderSfx(done: number, missed: number) {
  const { play } = useArcadeSfx();
  const seen = useRef({ done, missed });
  const lastHonk = useRef<number | null>(null);
  useEffect(() => {
    const was = seen.current;
    if (done > was.done) play("success");
    if (missed > was.missed) {
      const now = performance.now();
      if (missHonkDue(lastHonk.current, now)) {
        lastHonk.current = now;
        play("honk", { volume: 0.7 });
      }
    }
    seen.current = { done, missed };
  }, [done, missed, play]);
}

/** Holder rows the TV panel shows at once (it must stay on a 720p screen with 28 players). */
const TV_HOLDERS = 6;
/** Names on the TV's "Waiting on" line before "+N more". */
const TV_WAITING_NAMES = 4;

function TvMissionControl({ state, snapshot, membersById }: { state: CoopState; snapshot: LobbySnapshot; membersById: Save2026TvProps["membersById"] }) {
  const fuel = fuelOf(state);
  const done = state.ordersDone ?? 0;
  const missed = state.ordersMissed ?? 0;
  useOrderSfx(done, missed);
  const name = (id: string) => seatName(snapshot, id, membersById);
  // The most urgent few fit the panel at 28 players; the rest become "+N more".
  const orders = [...ordersOf(state)].sort((x, y) => x.remainingMs - y.remainingMs);
  const shown = orders.slice(0, TV_HOLDERS);
  const recent = (state.recentOrders ?? []).slice(0, 4);
  // #98: every tank cue comes from the server's tank state: the order target only while filling, the gold hold only
  // while held, TANK FULL only once full. #95: until full, the TV names who the tank is still waiting on.
  const tank = tankOf(state);
  const waiting = tank === "full" ? "" : waitingLine(state, TV_WAITING_NAMES);
  return (
    <div className="s26-card s26-mission" data-testid="save2026-tv-switchboard" data-advancing={state.advancing || undefined}>
      <StageHead title="Mission Control" stage="Stage 1 of 2" />
      <div className="s26-mission-body">
        <FuelTank fuel={fuel} full={tank === "full"} />
        <div className="s26-mission-side">
          <p className="s26-tally" data-testid="save2026-tally">
            <span className="s26-tally-done">
              <b className="rr-numeral">{done}</b> done
            </span>
            <span className="s26-tally-miss">
              <b className="rr-numeral">{missed}</b> fizzled
            </span>
            {tank === "filling" && state.ordersToFill ? <small>Fill it with {state.ordersToFill} orders!</small> : null}
          </p>
          {waiting ? (
            <p className="s26-waitingon" data-testid="save2026-tv-waiting-on" data-held={tank === "held" || undefined}>
              <span>Everyone plays!</span> {waiting}
            </p>
          ) : null}
          {tank === "full" ? (
            <p className="s26-advancing" data-testid="save2026-advancing" role="status">
              TANK FULL! To the launch pad…
            </p>
          ) : orders.length === 0 ? (
            <p className="s26-lede s26-standby">Orders incoming… hands on your gadgets!</p>
          ) : (
            <ul className="s26-holders" aria-label="Who is shouting an order" data-testid="save2026-holders">
              {shown.map((o) => (
                <HolderRow key={o.id} order={o} snapshot={snapshot} name={name} />
              ))}
              {orders.length > shown.length ? (
                <li className="s26-holder-more" data-testid="save2026-holders-more">
                  +{orders.length - shown.length} more shouting!
                </li>
              ) : null}
            </ul>
          )}
        </div>
      </div>
      {recent.length > 0 ? (
        <ol className="s26-ticker" aria-label="Finished orders" data-testid="save2026-ticker">
          {recent.map((r) => (
            <li key={r.id} data-done={r.done || undefined}>
              {tickerLine(r, name)}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** "Rose → Hal" with a countdown. Never the order text: the room has to hear it from Rose. */
function HolderRow({ order, snapshot, name }: { order: CoopOrder; snapshot: LobbySnapshot; name: (id: string) => string }) {
  const holder = findPlayer(snapshot, order.shownToSeatId);
  const secs = useOrderSeconds(order);
  const self = order.shownToSeatId === order.ownerSeatId;
  return (
    <li className="s26-holder" data-urgent={secs <= 4 || undefined} data-order={order.id}>
      {holder ? <StickerAvatar name={holder.name} imageUrl={holder.avatar.selfieUrl} color={holder.avatar.bodyColor} size={34} /> : null}
      <span className="s26-holder-names">
        <b>{name(order.shownToSeatId)}</b>
        {self ? <span> has an order!</span> : <span> is shouting at <b>{name(order.ownerSeatId)}</b></span>}
      </span>
      <span className="s26-holder-time rr-numeral" style={{ ["--s26-left" as string]: orderLeft(order) }}>
        {secs}s
      </span>
    </li>
  );
}

/** A glass fuel tank on a launch gantry; the little rocket on top rises as it fills. */
function FuelTank({ fuel, full }: { fuel: number; full: boolean }) {
  const h = 150;
  const level = (fuel / 100) * h;
  return (
    <figure className="s26-tank" data-full={full || undefined} data-testid="save2026-fuel" data-value={fuel}>
      <svg viewBox="0 0 140 230" role="img" aria-label={`Rocket fuel ${fuel}%`}>
        <g className="s26-tank-rocket" style={{ transform: `translateY(${-fuel * 0.22}px)` }}>
          <path d="M70 6 Q84 20 84 40 L84 54 L56 54 L56 40 Q56 20 70 6 Z" className="s26-tank-rocket-body" />
          <circle cx={70} cy={32} r={6} className="s26-tank-rocket-window" />
          <path d="M56 42 L46 58 L56 54 Z M84 42 L94 58 L84 54 Z" className="s26-tank-rocket-fin" />
        </g>
        <rect x={30} y={64} width={80} height={h + 8} rx={18} className="s26-tank-glass" />
        <clipPath id="s26-tank-clip">
          <rect x={34} y={68} width={72} height={h} rx={14} />
        </clipPath>
        <g clipPath="url(#s26-tank-clip)">
          <rect x={34} y={68 + h - level} width={72} height={level + 4} className="s26-tank-fuel" />
          <path d={`M34 ${68 + h - level} q9 -6 18 0 t18 0 t18 0 t18 0`} className="s26-tank-wave" />
        </g>
        {[25, 50, 75].map((t) => (
          <line key={t} x1={98} x2={106} y1={68 + h - (t / 100) * h} y2={68 + h - (t / 100) * h} className="s26-tank-tick" />
        ))}
        <rect x={42} y={78} width={10} height={h - 24} rx={5} className="s26-tank-shine" />
      </svg>
      <figcaption>
        <span>Rocket fuel</span>
        <b className="rr-numeral">{fuel}%</b>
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
          <p className="s26-vault-call">{state.vaultCharged ? "VAULT CHARGED! Liftoff in 3… 2… 1…" : "Everyone mash LAUNCH 2026!"}</p>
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

/** Comic smoke puff: three overlapping cel circles with an ink rim (rims first, fills on top). */
function Puff({ x, y, r, className }: { x: number; y: number; r: number; className: string }) {
  const lobes = [
    [x - r * 0.9, y + r * 0.15, r * 0.75],
    [x, y - r * 0.25, r],
    [x + r * 0.95, y + r * 0.1, r * 0.8],
  ] as const;
  return (
    <g className={`s26-puff ${className}`}>
      {lobes.map(([cx, cy, rr], i) => (
        <circle key={`rim${i}`} cx={cx} cy={cy} r={rr + 2.5} fill="var(--s26-ink)" />
      ))}
      {lobes.map(([cx, cy, rr], i) => (
        <circle key={`fill${i}`} cx={cx} cy={cy} r={rr} fill="#FFFDF6" />
      ))}
      <ellipse cx={x} cy={y + r * 0.45} rx={r * 1.6} ry={r * 0.35} fill="#E9DCC6" />
    </g>
  );
}

/** Confetti strips: [x, y, fill, rotation°]; each flies out from the rocket's apex. */
const CONFETTI: ReadonlyArray<readonly [number, number, string, number]> = [
  [-70, -60, "var(--s26-coral)", -30],
  [-40, -88, "var(--s26-gold)", 20],
  [-8, -100, "var(--s26-sky)", 60],
  [30, -92, "var(--s26-mint)", -50],
  [66, -66, "var(--s26-coral)", 35],
  [84, -30, "var(--s26-gold)", -15],
  [-90, -24, "var(--s26-mint)", 45],
  [52, -104, "var(--s26-gold)", 70],
  [-58, -108, "var(--s26-sky)", -65],
];

/**
 * The 2026 time capsule blasting off: ignition shake on the pad, a flickering thruster flame, billowing comic
 * smoke, the rocket rising through a spinning sunburst and a confetti pop at the top. Pure SVG + CSS (no extra
 * canvas, D-17). Its resting pose is the finished liftoff, so `prefers-reduced-motion` shows a calm still.
 */
function RocketLiftoff() {
  return (
    <div className="s26-liftoff" data-testid="save2026-rocket" aria-hidden>
      <svg viewBox="-160 -130 320 230" className="s26-liftoff-svg">
        <g className="s26-sunburst">
          {Array.from({ length: 16 }, (_, i) => (
            <path key={i} d="M0 0 L-14 -150 L14 -150 Z" transform={`rotate(${i * 22.5})`} fill={i % 2 ? "#FFE7A3" : "#FFD96B"} />
          ))}
        </g>
        <g className="s26-pad">
          <rect x={-64} y={74} width={128} height={16} rx={6} fill="#8E8AA8" stroke="var(--s26-ink)" strokeWidth={4} />
          <rect x={-44} y={64} width={88} height={14} rx={5} fill="#C9C4DD" stroke="var(--s26-ink)" strokeWidth={4} />
          <path d="M-52 64 L-60 30 M52 64 L60 30" stroke="var(--s26-ink)" strokeWidth={5} strokeLinecap="round" />
        </g>
        <g className="s26-smoke">
          <Puff x={-58} y={66} r={20} className="s26-puff-l" />
          <Puff x={58} y={66} r={20} className="s26-puff-r" />
          <Puff x={0} y={74} r={24} className="s26-puff-c" />
        </g>
        <g className="s26-rocket-fly">
          <g className="s26-rocket-shake">
            <g className="s26-flame">
              <path d="M-16 40 Q0 104 16 40 Z" fill="var(--s26-coral)" stroke="var(--s26-ink)" strokeWidth={4} strokeLinejoin="round" />
              <path d="M-9 40 Q0 82 9 40 Z" fill="var(--s26-gold)" />
              <path d="M-4 40 Q0 62 4 40 Z" fill="#FFFDF3" />
            </g>
            <path
              d="M-20 14 L-38 40 L-38 48 L-18 38 Z M20 14 L38 40 L38 48 L18 38 Z"
              fill="var(--s26-coral)"
              stroke="var(--s26-ink)"
              strokeWidth={4}
              strokeLinejoin="round"
            />
            <path d="M-20 42 L-20 -28 Q0 -78 20 -28 L20 42 Z" fill="var(--s26-cream)" stroke="var(--s26-ink)" strokeWidth={4.5} strokeLinejoin="round" />
            <path d="M-14 -32 Q0 -70 14 -32 Z" fill="var(--s26-coral)" />
            <path d="M-18 40 L-18 -26 Q-12 -46 -6 -54 Q-12 -28 -10 40 Z" fill="#F2E3CB" />
            <circle cx={0} cy={-8} r={10} fill="var(--s26-sky)" stroke="var(--s26-ink)" strokeWidth={4} />
            <circle cx={-3} cy={-11} r={3} fill="#FFFDF6" />
            <text x={0} y={27} textAnchor="middle" className="s26-rocket-year">
              2026
            </text>
            <rect x={-6} y={40} width={12} height={6} fill="var(--s26-ink)" />
          </g>
        </g>
        <g className="s26-confetti">
          {CONFETTI.map(([x, y, fill, turn], i) => (
            <g key={i} transform={`translate(${x} ${y}) rotate(${turn})`}>
              <rect x={-4} y={-7} width={8} height={14} rx={2} fill={fill} stroke="var(--s26-ink)" strokeWidth={2} />
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}

function TvLaunched({ state, snapshot, membersById }: { state: CoopState; snapshot: LobbySnapshot; membersById: Save2026TvProps["membersById"] }) {
  const forced = wasForced(state);
  return (
    <div className="s26-card s26-launched" data-testid="save2026-tv-launched" data-forced={forced || undefined}>
      <RocketLiftoff />
      <h2 className="s26-hero-title s26-saved">2026 SAVED!</h2>
      {state.contributorSeatIds.length > 0 ? (
        <p className="s26-bonus" data-testid="save2026-team-bonus">
          {bonusLine(state)}
        </p>
      ) : null}
      {forced ? (
        <p className="s26-forced" data-testid="save2026-forced">
          {state.switchboardForced && state.launchForced
            ? "The Game Master topped up the tank AND kicked the vault open. Half bonus, full drama."
            : state.launchForced
              ? "The Game Master gave the vault a little nudge. Half bonus, zero shame."
              : "The Game Master topped up the tank. Half bonus, full drama."}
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
