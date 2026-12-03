/** GM Studio header: the show's Cozy / Unhinged spice switch (`GET`/`PUT /api/gm/spice`, D-27). */
import { useEffect, useMemo, useState } from "react";
import type { GmStudioOverview, SpiceLevel, SpiceStatus, SurveyPresetId, SurveyQuestion } from "@rewind-rumble/protocol";
import { useArcadeSfx } from "@rewind-rumble/design-system";
import { friendlyError } from "../../api/client";
import { surveyPreset } from "../../lib/survey";
import { SPICE_META, presetConflictCount, type GmFeudApi } from "./gmFeudApi";
import { STARTER_DECKS, presetForSpice } from "./SurveyPanel";

const LEVELS: SpiceLevel[] = ["cozy", "unhinged"];

/** The deck-sync offer shown when the survey deck isn't the starter deck for the current spice. */
export interface PresetOffer {
  preset: SurveyPresetId;
  /** Answers to the current deck that a swap would drop. */
  answers: number;
  confirming: boolean;
  busy: boolean;
  onLoad: () => void;
  onCancel: () => void;
}

export interface SpiceSwitchProps {
  value: SpiceLevel | null;
  busy?: boolean;
  /** Why the switch is unavailable (e.g. Demo Mode has no host server). */
  unavailable?: string | null;
  error?: string | null;
  offer?: PresetOffer | null;
  onChange: (spice: SpiceLevel) => void;
}

/** Stateless segmented switch, so tests can walk its buttons without a DOM. */
export function SpiceSwitch({ value, busy = false, unavailable = null, error = null, offer = null, onChange }: SpiceSwitchProps) {
  const line = unavailable ?? error ?? (value ? SPICE_META[value].line : "Loading the show's tone…");
  return (
    <div className="rr-gm-spice" data-testid="gm-spice-toggle" data-spice={value ?? undefined}>
      <div className="rr-gm-spice-switch" role="radiogroup" aria-label="Show spice">
        <span className="rr-gm-spice-title">Spice</span>
        {LEVELS.map((level) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={value === level}
            className="rr-gm-spice-option"
            data-level={level}
            disabled={busy || unavailable !== null}
            onClick={() => {
              if (value !== level) onChange(level);
            }}
          >
            <span aria-hidden="true">{SPICE_META[level].emoji}</span> {SPICE_META[level].label}
          </button>
        ))}
      </div>
      <p className={`rr-gm-spice-line${error ? " is-error" : ""}`} role={error ? "alert" : undefined}>
        {line}
      </p>
      {offer && !unavailable ? <PresetOfferRow {...offer} /> : null}
    </div>
  );
}

export function PresetOfferRow({ preset, answers, confirming, busy, onLoad, onCancel }: PresetOffer) {
  const deck = STARTER_DECKS[preset];
  const name = deck.label.split(" ")[0];
  return (
    <p className="rr-gm-spice-offer" data-testid="gm-spice-preset" data-confirming={confirming}>
      {confirming ? (
        <>
          <span>
            {answers > 0
              ? `Replace the survey deck? ${answers} answer${answers === 1 ? "" : "s"} to the current questions will be dropped.`
              : "Replace the survey deck? Your custom questions will be replaced."}
          </span>
          <button type="button" className="rr-link-button" disabled={busy} onClick={onLoad}>
            {deck.emoji} Replace with {deck.label}
          </button>
          <button type="button" className="rr-link-button" disabled={busy} onClick={onCancel}>
            Keep my deck
          </button>
        </>
      ) : (
        <>
          <span>The survey deck isn't the {name} starter deck.</span>
          <button type="button" className="rr-link-button" disabled={busy} onClick={onLoad}>
            {deck.emoji} Load {name} preset
          </button>
        </>
      )}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Sync with the server
// ---------------------------------------------------------------------------

export interface SpiceView {
  spice: SpiceLevel | null;
  status: SpiceStatus | null;
  busy: boolean;
  error: string | null;
}

/**
 * The spice switch's server sync. Every PUT bumps a monotonic sequence number: only the newest
 * request's answer is shown, and the initial GET is dropped if it was aborted (unmount) or ANY
 * change started after it, so a slow first load can never overwrite the GM's click.
 */
export function createSpiceSync(api: Pick<GmFeudApi, "getSpice" | "setSpice">, emit: (view: SpiceView) => void) {
  let seq = 0;
  let confirmedSeq = -1;
  let confirmed: SpiceLevel | null = null;
  let view: SpiceView = { spice: null, status: null, busy: false, error: null };
  const update = (patch: Partial<SpiceView>) => {
    view = { ...view, ...patch };
    emit(view);
  };
  const confirm = (at: number, status: SpiceStatus) => {
    if (at < confirmedSeq) return;
    confirmedSeq = at;
    confirmed = status.spice;
  };
  return {
    view: () => view,
    async load(signal?: AbortSignal): Promise<void> {
      const startedAt = seq;
      try {
        const status = await api.getSpice(signal);
        if (signal?.aborted || seq !== startedAt) return;
        confirm(startedAt, status);
        update({ spice: status.spice, status, error: null });
      } catch (e) {
        if (signal?.aborted || seq !== startedAt) return;
        update({ error: friendlyError(e) });
      }
    },
    async change(next: SpiceLevel): Promise<SpiceStatus | null> {
      const mine = ++seq;
      update({ spice: next, busy: true, error: null });
      try {
        const status = await api.setSpice(next);
        confirm(mine, status);
        if (mine === seq) update({ spice: status.spice, status, busy: false });
        return status;
      } catch (e) {
        if (mine === seq) update({ spice: confirmed, busy: false, error: friendlyError(e) });
        return null;
      }
    },
  };
}

/** Same questions, in the same order, as a starter deck (edits in the Survey tab break the match). */
export function deckMatchesPreset(questions: SurveyQuestion[], preset: SurveyPresetId): boolean {
  const deck = surveyPreset(preset);
  const sig = (q: SurveyQuestion) => JSON.stringify([q.id, q.kind, q.prompt, q.choices, q.allowCustomAnswer]);
  return questions.length === deck.length && questions.every((q, i) => sig(q) === sig(deck[i]));
}

/** Answers that belong to the current deck (what loading a different starter deck would drop). */
export function deckAnswerCount(overview: Pick<GmStudioOverview, "surveyQuestions" | "surveyAnswers">): number {
  const ids = new Set(overview.surveyQuestions.map((q) => q.id));
  return overview.surveyAnswers.filter((a) => ids.has(a.questionId)).length;
}

/** Neither starter deck: the GM wrote or edited these questions. */
export function isCustomDeck(questions: SurveyQuestion[]): boolean {
  return !deckMatchesPreset(questions, "clean") && !deckMatchesPreset(questions, "unhinged");
}

export type PresetLoadResult = { kind: "confirm"; answers: number } | { kind: "loaded"; overview: GmStudioOverview };

export interface PresetLoadDeps {
  liveAnswers: () => Promise<number>;
  /** `POST /api/gm/survey/preset`, refused (409) if more than `expectAnswerCount` answers exist. */
  load: (expectAnswerCount: number) => Promise<GmStudioOverview>;
}

/** The real wiring: live count from `GET /api/gm/spice`, guarded load through the feud API. */
export function presetLoadDeps(api: Pick<GmFeudApi, "getSpice" | "loadSurveyPreset">, preset: SurveyPresetId): PresetLoadDeps {
  return {
    liveAnswers: async () => (await api.getSpice()).deckAnswers,
    load: (expectAnswerCount) => api.loadSurveyPreset(preset, expectAnswerCount),
  };
}

/**
 * Load preset, guarded by the server's LIVE answer count (`GET /api/gm/spice` → `deckAnswers`),
 * never the count from when Studio opened: a player may have answered since. Answers (or a custom
 * deck) need an explicit confirmation showing that live count; a confirmation only covers the
 * count it showed, so if more answers arrived meanwhile the GM is asked again. The POST carries
 * that count too (0 when nothing was confirmed), so an answer landing between the GET and the POST
 * is refused by the server (409) under the same lock as the swap, and the GM is asked again.
 */
export async function loadPresetChecked(
  deps: PresetLoadDeps,
  customDeck: boolean,
  /** The live count the GM already confirmed dropping, or `null` before any confirmation. */
  confirmed: number | null,
): Promise<PresetLoadResult> {
  const answers = await deps.liveAnswers();
  const needsConfirm = answers > 0 || customDeck;
  if (needsConfirm && (confirmed === null || answers > confirmed)) return { kind: "confirm", answers };
  try {
    return { kind: "loaded", overview: await deps.load(confirmed ?? 0) };
  } catch (e) {
    const live = presetConflictCount(e);
    if (live === null) throw e;
    return { kind: "confirm", answers: live };
  }
}

export interface SpiceToggleProps {
  feudApi: GmFeudApi;
  unavailable: string | null;
  onSpice: (spice: SpiceLevel | null) => void;
  overview: Pick<GmStudioOverview, "surveyQuestions" | "surveyAnswers">;
  /**
   * @deprecated Ignored: it can't carry the confirmed answer count, so the guarded load goes
   * through `feudApi.loadSurveyPreset`. Kept optional until GmStudio stops passing it.
   */
  loadPreset?: (preset: SurveyPresetId) => Promise<GmStudioOverview>;
  onOverview: (overview: GmStudioOverview) => void;
  /** The server swapped an untouched starter deck along with the spice: re-read the overview. */
  onDeckSwapped: () => void;
}

export function SpiceToggle({ feudApi, unavailable, onSpice, overview, onOverview, onDeckSwapped }: SpiceToggleProps) {
  const { play } = useArcadeSfx();
  const [view, setView] = useState<SpiceView>({ spice: null, status: null, busy: false, error: null });
  const sync = useMemo(() => createSpiceSync(feudApi, setView), [feudApi]);
  /** The live answer count the confirmation shows; `null` = not confirming. */
  const [confirmAnswers, setConfirmAnswers] = useState<number | null>(null);
  const confirming = confirmAnswers !== null;
  const [loading, setLoading] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);

  useEffect(() => {
    if (unavailable) return;
    const ctl = new AbortController();
    void sync.load(ctl.signal);
    return () => ctl.abort();
  }, [sync, unavailable]);

  useEffect(() => {
    onSpice(view.spice);
  }, [view.spice, onSpice]);

  const preset = view.spice ? presetForSpice(view.spice) : null;
  const offer: PresetOffer | null =
    preset && !view.busy && !deckMatchesPreset(overview.surveyQuestions, preset)
      ? {
          preset,
          answers: confirmAnswers ?? deckAnswerCount(overview),
          confirming,
          busy: loading,
          onCancel: () => setConfirmAnswers(null),
          onLoad: () => {
            setLoading(true);
            setPresetError(null);
            loadPresetChecked(presetLoadDeps(feudApi, preset), isCustomDeck(overview.surveyQuestions), confirmAnswers)
              .then((r) => {
                if (r.kind === "confirm") {
                  setConfirmAnswers(r.answers);
                  return;
                }
                onOverview(r.overview);
                setConfirmAnswers(null);
                play("success");
              })
              .catch((e) => setPresetError(friendlyError(e)))
              .finally(() => setLoading(false));
          },
        }
      : null;

  return (
    <SpiceSwitch
      value={view.spice}
      busy={view.busy}
      unavailable={unavailable}
      error={view.error ?? presetError}
      offer={offer}
      onChange={(next) => {
        play("click");
        setConfirmAnswers(null);
        setPresetError(null);
        void sync.change(next).then((status) => {
          if (status?.deckSwapped) onDeckSwapped();
        });
      }}
    />
  );
}
