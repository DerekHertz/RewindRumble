/**
 * DER-84: the host + player remote on one phone. A paired phone keeps its normal `/play` controller and gets
 * this compact bar pinned to the bottom of the screen: back, the pacing button, skip, and (one tap up) the
 * timer, Act 1–3 "jump to round" chips and blind Feud / Jeopardy controls. The bar reserves its own height
 * (`--rr-host-bar-h`), so it never covers the answer buttons.
 *
 * Fairness rule: `/ws/host` carries only the public frames every phone gets, never the answer keys. Feud tiles
 * are flipped by number and Jeopardy judged without the answer on screen; the laptop's `/gm` still shows the keys.
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { LobbySnapshot, RoomServerMessage, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput } from "@rewind-rumble/design-system";
import {
  advanceControls,
  feudHostButtons,
  feudHostLine,
  feudOf,
  jeopardyHostButtons,
  jeopardyHostLine,
  jeopardyOf,
  paceButtons,
  phaseTitle,
  RepSwap,
  roundProgress,
  timerControls,
  usePaceGate,
  type GmShowSend,
  type PaceButton,
} from "../pages/GmRemote";
import { useHostChannel } from "../lib/roomSocket";
import { createHostPhoneApi, HOST_FAIRNESS_NOTE, isHostCommand, parsePairHash, phoneLabel, type HostPhoneApi, type PairHash } from "../lib/hostPair";
import { friendlyError } from "../api/client";
import "./hostBar.css";

/** The acts whose rounds `show-jump-round` can open (the server refuses it elsewhere). */
const JUMP_PHASES: ReadonlySet<ShowStateSnapshot["phase"]> = new Set(["act1_receipts", "act2_freeze_frame", "act3_hot_seat"]);

export const BAR_HEIGHT_VAR = "--rr-host-bar-h";
export const BAR_BODY_CLASS = "rr-has-host-bar";
const OPEN_KEY = "rr-host-bar-open";

function jumpable(show: ShowStateSnapshot): show is ShowStateSnapshot & { roundIndex: number; totalRounds: number } {
  return JUMP_PHASES.has(show.phase) && "totalRounds" in show && "roundIndex" in show && show.totalRounds > 0;
}

/** "Back" re-opens the previous round of Acts 1–3 (`null` on the first round, an intro, or outside a quiz act). */
export function backMessage(show: ShowStateSnapshot): ShowGmClientMessage | null {
  if (!jumpable(show) || show.step === "intro" || show.roundIndex <= 0) return null;
  return { type: "show-jump-round", roundIndex: show.roundIndex - 1, expectVersion: show.version };
}

/** One numbered chip per round of the act (no titles or kinds: those come with the GM's cues, not here). */
export function jumpChips(show: ShowStateSnapshot): { index: number; label: string; current: boolean; msg: ShowGmClientMessage }[] {
  if (!jumpable(show)) return [];
  const current = show.step === "intro" ? null : show.roundIndex;
  return Array.from({ length: show.totalRounds }, (_, index) => ({
    index,
    label: String(index + 1),
    current: index === current,
    msg: { type: "show-jump-round", roundIndex: index, expectVersion: show.version },
  }));
}

/** Feud tiles by number only (the answers stay on the laptop): the still-hidden ones can be flipped. */
export function feudFlipButtons(show: ShowStateSnapshot): { tile: number; label: string; disabled: boolean; msg: ShowGmClientMessage }[] {
  const feud = feudOf(show);
  if (!feud) return [];
  const canFlip = feud.stage !== "faceoff";
  return feud.tiles.map((t, i) => ({
    tile: i,
    label: t.revealed ? `✓${t.rank}` : `#${t.rank}`,
    disabled: t.revealed || !canFlip,
    msg: { type: "show-feud-reveal", tile: i, expectVersion: show.version },
  }));
}

/** The pacing buttons the host bar shows (the same ones the GM remote shows, all on the host whitelist). */
export function hostPaceButtons(show: ShowStateSnapshot): PaceButton[] {
  return paceButtons(show).filter((b) => isHostCommand(b.msg));
}

/** Measures the bar into `--rr-host-bar-h` so the play screen above it shrinks instead of being covered. */
function useReservedHeight(ref: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const body = document.body;
    const apply = () => root.style.setProperty(BAR_HEIGHT_VAR, `${Math.ceil(el.getBoundingClientRect().height)}px`);
    apply();
    body.classList.add(BAR_BODY_CLASS);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      body.classList.remove(BAR_BODY_CLASS);
      root.style.removeProperty(BAR_HEIGHT_VAR);
    };
  }, [ref]);
}

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    window.localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Private mode: the bar just starts folded next time.
  }
}

/** PR #164: how often a reconnecting bar asks `/api/host/me` whether this phone is still the paired host. */
export const PAIRING_RECHECK_MS = 3000;

/**
 * PR #164: while the bar's socket is reconnecting, asks `/api/host/me` now and every `everyMs`. A laptop that
 * revoked the phone while it was offline, or a server restart (pairing lives in memory), refuses the socket
 * for good, so without this the bar would say "Reconnecting…" forever. `onUnpaired` runs once when the
 * answer is "not the host"; network errors are ignored (the next try asks again). Returns the stop function.
 */
export function watchPairing(
  api: Pick<HostPhoneApi, "me">,
  onUnpaired: () => void,
  { everyMs = PAIRING_RECHECK_MS, setTimer = setTimeout, clearTimer = clearTimeout }: { everyMs?: number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout } = {},
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctl = new AbortController();
  const ask = () => {
    api.me(ctl.signal).then(
      (r) => {
        if (stopped) return;
        if (!r.host) {
          stopped = true;
          onUnpaired();
          return;
        }
        timer = setTimer(ask, everyMs);
      },
      () => {
        if (!stopped) timer = setTimer(ask, everyMs);
      },
    );
  };
  ask();
  return () => {
    stopped = true;
    clearTimer(timer);
    ctl.abort();
  };
}

/**
 * PR #164: `/play#pair=CODE` scanned while `/play` is already open only changes the hash, so the shell listens
 * for `hashchange` too. Calls `onHash` for every pairing hash; returns the unsubscribe function.
 */
export function subscribePairHash(win: Pick<Window, "addEventListener" | "removeEventListener" | "location">, onHash: (hash: NonNullable<PairHash>) => void): () => void {
  const listener = () => {
    const h = parsePairHash(win.location.hash);
    if (h) onHash(h);
  };
  win.addEventListener("hashchange", listener);
  return () => win.removeEventListener("hashchange", listener);
}

/** Server refusals worth a line on the bar (a stale double tap is not). */
const QUIET_ERRORS = new Set(["stale_version"]);

export interface HostBarViewProps {
  show: ShowStateSnapshot | null;
  room: LobbySnapshot | null;
  online: boolean;
  send: (msg: ShowGmClientMessage) => boolean;
  notice?: string | null;
  open: boolean;
  onToggle: () => void;
  /** The pace gate to use (tests pass one that is holding); the bar makes its own otherwise. */
  pace?: ReturnType<typeof usePaceGate>;
}

/** The bar itself (pure view; `HostBar` wires the socket). */
export function HostBarView({ show, room, online, send, notice, open, onToggle, pace: givenPace }: HostBarViewProps) {
  const ref = useRef<HTMLElement | null>(null);
  useReservedHeight(ref);
  const ownPace = usePaceGate(show?.version ?? -1);
  const { gate, locked } = givenPace ?? ownPace;
  /**
   * PR #164: every show command the bar sends goes through the pace gate (only +15s skips it: two taps there
   * just add 30s). Once a command moves the show, the button in the same spot means something else (Strike →
   * Steal missed, Wrong → judging the rebound, NEXT → REVEAL), so `expectVersion` alone can't stop the second
   * tap of a double tap. Each gated button wears `data-pace-locked` while the gate holds.
   */
  const gatedSend: GmShowSend = (msg) => !!show && gate.tap({ version: show.version, send: () => send(msg) });
  const tap = (msg: ShowGmClientMessage) => (e: { timeStamp: number }) => {
    if (!show) return;
    gate.tap({ version: show.version, tappedAt: e.timeStamp, send: () => send(msg) });
  };
  const lock = locked || undefined;
  const nameOf = (seatId: string) => room?.players.find((p) => p.memberId === seatId)?.name ?? "Someone";
  const pace = show ? hostPaceButtons(show) : [];
  const primary = pace.find((b) => b.primary);
  const skip = pace.find((b) => b.id === "skip");
  const back = show ? backMessage(show) : null;
  const timer = show ? timerControls(show) : null;
  const advance = show ? advanceControls(show, room?.paused ?? false) : null;
  // The laptop paused the whole room: only the laptop can lift that, so Resume would do nothing here.
  const laptopPause = !!advance?.resumeRoom;
  const chips = show ? jumpChips(show) : [];
  const feud = show ? feudOf(show) : null;
  const jeopardy = show ? jeopardyOf(show) : null;
  const progress = show ? roundProgress(show) : null;
  const hasMore = !!(timer || advance || chips.length || feud || jeopardy);

  let panel: ReactNode = null;
  if (open && show) {
    panel = (
      <div className="rr-hostbar-panel" id="rr-hostbar-panel" data-testid="host-bar-panel">
        <p className="rr-hostbar-head">
          <strong>🎤 {phaseTitle(show.phase)}</strong>
          {progress ? <span>{progress}</span> : null}
        </p>
        {timer || advance ? (
          <div className="rr-hostbar-row" role="group" aria-label="Timer">
            {timer ? (
              <>
                <ArcadeButton size="sm" variant={timer.paused ? "mint" : "neutral"} data-testid="host-timer-pause" data-pace-locked={lock} disabled={!online} onClick={tap(timer.pause)}>
                  {timer.paused ? "▶ Resume timer" : "⏸ Pause timer"}
                </ArcadeButton>
                <ArcadeButton size="sm" variant="neutral" data-testid="host-timer-extend" disabled={!online} onClick={() => send(timer.extend)}>
                  +15s
                </ArcadeButton>
              </>
            ) : null}
            {advance ? (
              <ArcadeButton
                size="sm"
                variant={advance.paused ? "mint" : "neutral"}
                data-testid="host-advance-pause"
                data-pace-locked={lock}
                disabled={!online || laptopPause}
                aria-describedby={laptopPause ? "rr-hostbar-laptop-pause" : undefined}
                onClick={tap(advance.pause)}
              >
                {advance.paused ? "▶ Resume auto-next" : "⏸ Hold auto-next"}
              </ArcadeButton>
            ) : null}
            {laptopPause ? (
              <span className="rr-hostbar-why" id="rr-hostbar-laptop-pause" data-testid="host-laptop-pause">
                Paused on the laptop: resume it there.
              </span>
            ) : null}
          </div>
        ) : null}
        {chips.length ? (
          <nav className="rr-hostbar-jump" aria-label="Jump to round" data-testid="host-round-jumper">
            {chips.map((c) => (
              <button
                key={c.index}
                type="button"
                className={`rr-hostbar-chip${c.current ? " is-current" : ""}`}
                aria-current={c.current ? "step" : undefined}
                aria-label={`Jump to round ${c.label}`}
                disabled={c.current || !online}
                data-jump-round={c.index}
                data-pace-locked={lock}
                onClick={tap(c.msg)}
              >
                {c.label}
              </button>
            ))}
          </nav>
        ) : null}
        {feud ? (
          <section className="rr-hostbar-game" aria-label="Family Feud controls" data-testid="host-feud" data-stage={feud.stage}>
            <p className="rr-hostbar-line">{feudHostLine(feud, nameOf)}</p>
            {feud.stage === "faceoff" ? <RepSwap show={show} reps={feud} prefix="host-feud" nameOf={nameOf} sendShow={gatedSend} locked={locked} disabled={!online} /> : null}
            <div className="rr-hostbar-tiles" role="group" aria-label="Flip a tile by number">
              {feudFlipButtons(show).map((t) => (
                <button key={t.tile} type="button" className="rr-hostbar-tile" data-tile={t.tile} data-pace-locked={lock} disabled={t.disabled || !online} onClick={tap(t.msg)}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="rr-hostbar-row" role="group" aria-label="Board controls">
              {feudHostButtons(show, feud)
                .filter((b) => isHostCommand(b.msg))
                .map((b) => (
                  <ArcadeButton key={b.id} size="sm" variant={b.variant} disabled={b.disabled || !online} data-feud-action={b.id} data-pace-locked={lock} onClick={tap(b.msg)}>
                    {b.label}
                  </ArcadeButton>
                ))}
            </div>
          </section>
        ) : null}
        {jeopardy ? (
          <section className="rr-hostbar-game" aria-label="Personal Jeopardy controls" data-testid="host-jeopardy" data-phase={jeopardy.phase}>
            <p className="rr-hostbar-line">{jeopardyHostLine(jeopardy, nameOf)}</p>
            {jeopardy.phase === "board" ? (
              <div className="rr-hostbar-jp" role="group" aria-label="Open a square" style={{ gridTemplateColumns: `repeat(${jeopardy.categories.length}, 1fr)` }}>
                {jeopardy.categories.map((cat, ci) =>
                  cat.clues.map((sq, row) => (
                    <button
                      key={`${ci}:${row}`}
                      type="button"
                      className="rr-hostbar-tile"
                      style={{ gridColumn: ci + 1, gridRow: row + 1 }}
                      data-testid="host-jeopardy-square"
                      data-category={ci}
                      data-row={row}
                      disabled={sq.solved || !online}
                      data-pace-locked={lock}
                      aria-label={`${cat.title} for ${sq.value}`}
                      onClick={tap({ type: "show-jeopardy-pick", category: ci, row, expectVersion: show.version })}
                    >
                      {sq.solved ? "—" : sq.value}
                    </button>
                  )),
                )}
              </div>
            ) : null}
            {jeopardy.phase === "clue" ? <RepSwap show={show} reps={jeopardy} prefix="host-jeopardy" nameOf={nameOf} sendShow={gatedSend} locked={locked} disabled={!online} /> : null}
            <div className="rr-hostbar-row" role="group" aria-label="Jeopardy controls">
              {jeopardyHostButtons(show, jeopardy)
                .filter((b) => isHostCommand(b.msg))
                .map((b) => (
                  <ArcadeButton
                    key={b.testId}
                    size="sm"
                    variant={b.variant}
                    data-testid={b.testId.replace(/^gm-/, "host-")}
                    data-pace-locked={lock}
                    disabled={!online}
                    onClick={tap(b.msg)}
                  >
                    {b.label}
                  </ArcadeButton>
                ))}
            </div>
          </section>
        ) : null}
        <p className="rr-hostbar-fair" data-testid="host-fairness">
          {HOST_FAIRNESS_NOTE}
        </p>
      </div>
    );
  }

  return (
    <aside ref={ref} className={`rr-hostbar${open ? " is-open" : ""}`} aria-label="Host remote" data-testid="host-bar" data-online={online || undefined}>
      {panel}
      {notice ? (
        <p className="rr-hostbar-notice" role="status" data-testid="host-bar-notice">
          {notice}
        </p>
      ) : null}
      <div className="rr-hostbar-main" role="group" aria-label="Show pacing">
        <button type="button" className="rr-hostbar-side" data-testid="host-back" data-pace-locked={lock} disabled={!back || !online} aria-label="Back one round" onClick={back ? tap(back) : undefined}>
          ⏪
        </button>
        {primary ? (
          <ArcadeButton
            size="md"
            variant={primary.variant}
            className="rr-hostbar-primary"
            data-testid="host-pace"
            data-pace={primary.id}
            data-pace-locked={lock}
            disabled={!online}
            onClick={tap(primary.msg)}
          >
            {primary.label}
          </ArcadeButton>
        ) : (
          <span className="rr-hostbar-primary is-idle">{show && online ? "…" : "Reconnecting…"}</span>
        )}
        <button type="button" className="rr-hostbar-side" data-testid="host-skip" data-pace-locked={lock} disabled={!skip || !online} aria-label="Skip" onClick={skip ? tap(skip.msg) : undefined}>
          ⏭
        </button>
        <button
          type="button"
          className="rr-hostbar-side"
          data-testid="host-bar-toggle"
          aria-expanded={open}
          aria-controls="rr-hostbar-panel"
          aria-label={open ? "Hide host controls" : "More host controls"}
          data-has-more={hasMore || undefined}
          onClick={onToggle}
        >
          {open ? "▾" : "▴"}
        </button>
      </div>
    </aside>
  );
}

/**
 * The live bar for a paired phone: its own `/ws/host` socket (closed for good when the laptop revokes it).
 * PR #164: the controls stay off until the socket's opening snapshot arrives (a reconnect never acts on the
 * show it remembers), and a reconnecting bar re-checks the pairing, so a revoke or a server restart drops the
 * bar cleanly instead of leaving it on "Reconnecting…"; the player's controller above it carries on.
 */
export function HostBar({ onRevoked, api }: { onRevoked: () => void; api: Pick<HostPhoneApi, "me"> }) {
  const [open, setOpen] = useState(readOpen);
  const [notice, setNotice] = useState<string | null>(null);
  const onMessage = useCallback((msg: RoomServerMessage) => {
    if (msg.type === "error" && !QUIET_ERRORS.has(msg.code)) setNotice(msg.message);
    if (msg.type === "show-state") setNotice(null);
  }, []);
  const host = useHostChannel({ onMessage });
  useEffect(() => {
    if (host.revoked) onRevoked();
  }, [host.revoked, onRevoked]);
  useEffect(() => (host.status === "reconnecting" ? watchPairing(api, onRevoked) : undefined), [host.status, api, onRevoked]);
  const send = useCallback((msg: ShowGmClientMessage) => isHostCommand(msg) && host.send(msg), [host]);
  return (
    <HostBarView
      show={host.show}
      room={host.snapshot}
      online={host.status === "live" && host.synced}
      send={send}
      notice={notice}
      open={open}
      onToggle={() =>
        setOpen((o) => {
          writeOpen(!o);
          return !o;
        })
      }
    />
  );
}

type HostState = "checking" | "player" | "host" | "revoked";

/**
 * `/play`'s host state plus the generation of its host connection. PR #164: every successful redeem starts a new
 * generation (a fresh `/ws/host` with the new cookie), and a `kicked` from an older generation's socket (the
 * pairing this tab just replaced) is ignored, so it can't undo the re-pair.
 */
export interface HostShellState {
  mode: HostState;
  gen: number;
}

export type HostShellAction = { type: "checked"; host: boolean } | { type: "paired"; host: boolean } | { type: "revoked"; gen: number } | { type: "dismiss" };

export function hostShellReducer(s: HostShellState, a: HostShellAction): HostShellState {
  switch (a.type) {
    case "checked":
      return { ...s, mode: a.host ? "host" : "player" };
    case "paired":
      return { mode: a.host ? "host" : "player", gen: s.gen + 1 };
    case "revoked":
      return a.gen === s.gen && s.mode === "host" ? { ...s, mode: "revoked" } : s;
    case "dismiss":
      return { ...s, mode: "player" };
  }
}

/** `/play`'s pairing card: type the code `/gm` shows (or the QR filled it in). */
export function PairCard({ initialCode = "", busy, error, onPair, onCancel }: { initialCode?: string; busy: boolean; error: string | null; onPair: (code: string) => void; onCancel: () => void }) {
  const [code, setCode] = useState(initialCode);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim()) onPair(code.trim());
  };
  return (
    <form className="rr-hostbar rr-hostbar-pair" aria-label="Pair as host" data-testid="host-pair-card" onSubmit={submit}>
      <p className="rr-hostbar-head">
        <strong>🎤 Make this phone the host remote</strong>
      </p>
      <p className="rr-hostbar-line">Type the code shown on the laptop's /gm (home Wi-Fi only).</p>
      <div className="rr-hostbar-row">
        <ArcadeInput
          aria-label="Pairing code"
          data-testid="host-pair-code"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={12}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <ArcadeButton size="sm" variant="coral" type="submit" disabled={busy || !code.trim()} data-testid="host-pair-submit">
          PAIR
        </ArcadeButton>
        <ArcadeButton size="sm" variant="neutral" type="button" onClick={onCancel}>
          Not now
        </ArcadeButton>
      </div>
      {error ? (
        <p className="rr-hostbar-notice" role="alert" data-testid="host-pair-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function pairError(e: unknown): string {
  const status = typeof e === "object" && e && "status" in e ? (e as { status: number }).status : 0;
  if (status === 404 || status === 403) {
    return status === 404
      ? "Open the home Wi-Fi link (the laptop's address, port 3001) to pair; the public link can't."
      : "That code didn't work (they last 2 minutes and work once). Make a new one on the laptop.";
  }
  if (status === 429) return "Too many tries. Wait a minute, then ask the laptop for a new code.";
  return friendlyError(e);
}

/**
 * Wraps `/play`: checks whether this phone is the paired host (its HttpOnly cookie), redeems a `#pair=CODE`
 * from the `/gm` QR (then wipes it from the address bar), and pins the host bar under the player's controller.
 */
export function HostShell({ children, api: given }: { children: ReactNode; api?: HostPhoneApi }) {
  const [api] = useState(() => given ?? createHostPhoneApi());
  const [hash, setHash] = useState<PairHash>(() => (typeof window === "undefined" ? null : parsePairHash(window.location.hash)));
  const [{ mode: state, gen }, dispatch] = useReducer(hostShellReducer, { mode: "checking", gen: 0 });
  const [pairing, setPairing] = useState<{ code: string } | null>(hash && "manual" in hash ? { code: "" } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = useCallback(
    (code: string) => {
      setBusy(true);
      setError(null);
      api.pair({ code, label: phoneLabel(navigator.userAgent) }).then(
        (r) => {
          setBusy(false);
          setPairing(null);
          dispatch({ type: "paired", host: r.host });
        },
        (e: unknown) => {
          setBusy(false);
          setError(pairError(e));
          setPairing({ code: "" });
        },
      );
    },
    [api],
  );

  useEffect(() => {
    // The code must not linger in the address bar, history or a screenshot.
    if (hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (hash && "code" in hash) {
      pair(hash.code);
      return;
    }
    const ctl = new AbortController();
    api.me(ctl.signal).then(
      (r) => dispatch({ type: "checked", host: r.host }),
      () => dispatch({ type: "checked", host: false }),
    );
    return () => ctl.abort();
  }, [api, hash, pair]);

  // A QR scanned while /play is already open only changes the hash.
  useEffect(
    () =>
      subscribePairHash(window, (h) => {
        if ("manual" in h) setPairing({ code: "" });
        setHash(h);
      }),
    [],
  );

  const onRevoked = useCallback(() => dispatch({ type: "revoked", gen }), [gen]);

  return (
    <>
      {children}
      {state === "host" ? <HostBar key={gen} onRevoked={onRevoked} api={api} /> : null}
      {state === "revoked" ? (
        <p className="rr-hostbar rr-hostbar-gone" role="status" data-testid="host-revoked">
          This phone is no longer the host remote. Pair it again from /gm on the laptop.
          <button type="button" className="rr-hostbar-side" aria-label="Dismiss" onClick={() => dispatch({ type: "dismiss" })}>
            ✕
          </button>
        </p>
      ) : null}
      {pairing && state !== "host" ? <PairCard initialCode={pairing.code} busy={busy} error={error} onPair={pair} onCancel={() => setPairing(null)} /> : null}
    </>
  );
}
