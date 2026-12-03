/**
 * GM Studio → 📋 Google Forms: drop or paste a Google Forms CSV, preview it on the server (nothing
 * is written), vet every quote / answer cluster / Most Likely tally, then import ONLY the checked
 * items into the local, gitignored data directory (D-27).
 */
import { useReducer, useRef, useState, type DragEvent } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, FormsCsvPreview, FormsRespondentPreview, SpiceLevel } from "@rewind-rumble/protocol";
import presets from "../../../../../content/survey-presets.json";
import { CSV_TOO_LARGE, MAX_CSV_BYTES, csvBytes, csvError, type GmFeudApi } from "./gmFeudApi";
import {
  EMPTY_WORKBENCH,
  aliasPayload,
  aliasesOf,
  buildImportRequest,
  canImport,
  draftProblems,
  hasCurrentPreview,
  importSummary,
  includedCounts,
  overrideGroups,
  overrideRespondent,
  undoOverride,
  workbenchSession,
  type AliasOverrides,
  type WorkbenchAction,
  type WorkbenchDraft,
  type WorkbenchSection,
} from "./formsWorkbench";

/** Google Forms prompt ideas, per spice, from the shared prompt bank. */
const STARTERS: Record<SpiceLevel, string[]> = presets.formsStarters;

export const SECTION_META: Record<WorkbenchSection, { label: string; emoji: string; empty: string }> = {
  surveySays: { label: "Survey Says!", emoji: "📊", empty: "No question had an answer shared by 2+ people." },
  whoWroteThat: { label: "Who Wrote That?!", emoji: "🕵️", empty: "No one-of-a-kind answers from a matched family member." },
  mostLikely: { label: "Most Likely To", emoji: "👉", empty: "No \"Most likely to…\" columns matched the roster." },
};
const SECTIONS = Object.keys(SECTION_META) as WorkbenchSection[];

const KIND_LABEL: Record<FormsCsvPreview["columns"][number]["kind"], string> = {
  timestamp: "skipped: timestamp",
  contact: "skipped: contact info",
  name: "responder name",
  most_likely: "Most Likely To",
  free_text: "free text",
  ignored: "ignored",
};

/** The client-side size gate (the server answers 413 past the same limit). */
export function csvSizeProblem(bytes: number): string | null {
  return bytes > MAX_CSV_BYTES ? CSV_TOO_LARGE : null;
}

export interface FormsCsvWorkbenchProps {
  feudApi: GmFeudApi;
  members: FamilyMember[];
  spice: SpiceLevel | null;
  /** Why the workbench can't reach the host server (Demo Mode), else `null`. */
  unavailable: string | null;
  onImported?: () => void;
}

export function FormsCsvWorkbench({ feudApi, members, spice, unavailable, onImported }: FormsCsvWorkbenchProps) {
  const { play } = useArcadeSfx();
  const [state, send] = useReducer(workbenchSession, EMPTY_WORKBENCH);
  const [section, setSection] = useState<WorkbenchSection>("surveySays");
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [loaderOpen, setLoaderOpen] = useState(true);
  // The CSV version a request was made for; a reply for an older one is dropped by the reducer.
  const latest = useRef(state);
  latest.current = state;

  const runPreview = async (mode: "load" | "remap", aliases: AliasOverrides) => {
    const { csv, csvVersion } = latest.current;
    const tooBig = csvSizeProblem(csvBytes(csv));
    if (tooBig) {
      send({ type: "preview-failed", csvVersion, mode: "load", error: tooBig, aliases: {} });
      return;
    }
    setBusy(true);
    setSummary(null);
    send({ type: "error", error: null });
    try {
      const preview = await feudApi.previewFormsCsv(csv, aliasPayload(aliases));
      send({ type: "preview-ok", csvVersion, preview, aliases });
      setLoaderOpen(false);
    } catch (e) {
      send({ type: "preview-failed", csvVersion, mode, error: csvError(e), aliases });
    } finally {
      setBusy(false);
    }
  };

  const setCsv = (csv: string, fileName: string | null) => {
    setSummary(null);
    send({ type: "csv", csv, fileName });
  };

  const readFile = (file: File) => {
    const tooBig = csvSizeProblem(file.size);
    if (tooBig) {
      setCsv("", null);
      send({ type: "error", error: tooBig });
      return;
    }
    void file.text().then((text) => setCsv(text, file.name));
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  };

  const doImport = async () => {
    if (!canImport(state) || !state.draft) return;
    setBusy(true);
    send({ type: "error", error: null });
    try {
      const res = await feudApi.importFormsCsv(buildImportRequest(state.draft));
      setSummary(importSummary(res));
      play("success");
      onImported?.();
    } catch (e) {
      send({ type: "error", error: csvError(e) });
    } finally {
      setBusy(false);
    }
  };

  if (unavailable) {
    return (
      <ToyCard padding="md" role="region" aria-label="Google Forms importer">
        <h3 className="rr-h3" style={{ marginTop: 0 }}>
          📋 Google Forms importer
        </h3>
        <p className="rr-hint">{unavailable}</p>
      </ToyCard>
    );
  }

  const { csv, fileName, preview, draft, error, aliases, previewStale } = state;
  // `shown`: a preview of this CSV is on screen; `ready`: it also matches the roster mapping.
  const shown = hasCurrentPreview(state);
  const ready = canImport(state);

  return (
    <div className="rr-gmx" data-testid="gm-forms-workbench">
      {preview && shown && !loaderOpen ? (
        <div className="rr-gmx-loaded" role="region" aria-label="Loaded CSV">
          <span className="rr-gmx-loaded-name">📄 {fileName ?? "Pasted CSV"}</span>
          <ToyBadge variant="mint">Preview only: nothing saved yet</ToyBadge>
          <span className="rr-gmx-loaded-meta">
            {preview.respondents.length} responders · {preview.columns.length} columns
          </span>
          <span className="rr-spacer" />
          <button type="button" className="rr-link-button" onClick={() => setLoaderOpen(true)}>
            Load a different CSV
          </button>
        </div>
      ) : (
        <ToyCard padding="md" role="region" aria-label="Load a Google Forms CSV">
          <div className="rr-gmx-load">
            <div className="rr-gmx-load-main">
              <h3 className="rr-h3" style={{ marginTop: 0 }}>
                📋 Google Forms CSV
              </h3>
              <p className="rr-hint">
                In Google Forms: Responses → ⋮ → <strong>Download responses (.csv)</strong>. Preview only reads it: nothing is
                saved and nothing reaches the TV until you approve it below.
              </p>
              <label
                className="rr-gmx-drop"
                data-dragging={dragging}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="rr-gmx-file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) readFile(file);
                    e.target.value = "";
                  }}
                />
                <span className="rr-gmx-drop-title">{fileName ? `📄 ${fileName}` : "Drop the .csv here or click to pick it"}</span>
                <span className="rr-gmx-drop-sub">UTF-8, up to 2 MiB. Email and phone columns are skipped automatically.</span>
              </label>
              <label className="rr-gmx-paste-label" htmlFor="rr-gmx-paste">
                …or paste the CSV
              </label>
              <textarea
                id="rr-gmx-paste"
                className="rr-gmx-paste"
                rows={4}
                spellCheck={false}
                placeholder={'Timestamp,What\'s your name?,Name something that gets passed around\n2026-12-01 18:02,Aunt Maya,the gravy'}
                value={csv}
                onChange={(e) => setCsv(e.target.value, null)}
              />
              <div className="rr-row rr-wrap">
                <ArcadeButton variant="sky" loading={busy && !draft} disabled={busy || !csv.trim()} onClick={() => void runPreview("load", {})}>
                  🔍 Preview CSV
                </ArcadeButton>
                {ready ? <ToyBadge variant="mint">Preview only: nothing saved yet</ToyBadge> : null}
              </div>
            </div>
            <aside className="rr-gmx-ideas" aria-label="Prompt ideas">
              <p className="rr-gmx-ideas-title">
                {spice === "cozy" ? "🧁 Cozy" : "🌶️ Unhinged"} prompt ideas for your form
              </p>
              <ul>
                {STARTERS[spice ?? "unhinged"].slice(0, 6).map((idea) => (
                  <li key={idea}>{idea}</li>
                ))}
              </ul>
            </aside>
          </div>
        </ToyCard>
      )}

      {error ? <ToastBanner tone="error" title="Couldn't read that CSV" description={error} /> : null}

      {preview && draft && shown ? (
        <WorkbenchPreview
          preview={preview}
          draft={draft}
          members={members}
          overrides={aliases}
          section={section}
          busy={busy}
          summary={summary}
          canImport={ready}
          stale={previewStale}
          onSection={setSection}
          dispatch={(action) => {
            setSummary(null);
            send({ type: "draft", action });
          }}
          onAlias={(r, memberId) => void runPreview("remap", overrideRespondent(aliases, r, memberId))}
          onUndoAlias={(group) => void runPreview("remap", undoOverride(aliases, group))}
          onImport={() => void doImport()}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preview (stateless: tests render it and walk its handlers)
// ---------------------------------------------------------------------------

const IGNORE = "__ignore";

export interface WorkbenchPreviewProps {
  preview: FormsCsvPreview;
  draft: WorkbenchDraft;
  members: FamilyMember[];
  overrides: AliasOverrides;
  section: WorkbenchSection;
  busy: boolean;
  summary: string | null;
  /** `false` while the preview no longer matches the CSV in the box (or its roster mapping). */
  canImport: boolean;
  /** A roster remap's re-preview failed: this preview shows the OLD mapping until a fresh one succeeds. */
  stale?: boolean;
  onSection: (s: WorkbenchSection) => void;
  dispatch: (a: WorkbenchAction) => void;
  /** Remaps EVERY name the respondent wrote; `memberId` `null` ignores them. */
  onAlias: (respondent: FormsRespondentPreview, memberId: string | null) => void;
  /** Undoes one override group (a respondent's aliases together). */
  onUndoAlias: (group: string) => void;
  onImport: () => void;
}

export function WorkbenchPreview(props: WorkbenchPreviewProps) {
  const { preview, draft, members, overrides, section, busy, summary, canImport, stale, onSection, dispatch, onAlias, onUndoAlias, onImport } =
    props;
  const counts = includedCounts(draft);
  const problems = draftProblems(draft);
  const total = counts.surveySays + counts.whoWroteThat + counts.mostLikely;
  const memberById = new Map(members.map((m) => [m.id, m]));
  const nameOf = (id: string) => memberById.get(id)?.name ?? "Someone";
  const skipped = preview.columns.filter((c) => c.kind === "contact" || c.kind === "timestamp" || c.kind === "ignored");

  return (
    <>
      {preview.warnings.length > 0 || skipped.length > 0 ? (
        <div className="rr-gmx-warnings" role="status" data-testid="gm-forms-warnings">
          <p className="rr-gmx-warnings-title">⚠️ Heads up before you import</p>
          <ul>
            {skipped.length > 0 ? (
              <li>
                Skipped {skipped.length} column{skipped.length === 1 ? "" : "s"}:{" "}
                {skipped.map((c) => `${c.header || "(blank)"} (${KIND_LABEL[c.kind]})`).join(", ")}
              </li>
            ) : null}
            {preview.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="rr-gmx-grid">
        <ToyCard padding="md" role="region" aria-label="Respondents and roster matches">
          <h3 className="rr-h3" style={{ marginTop: 0 }}>
            👪 Respondents → roster ({preview.respondents.length})
          </h3>
          <p className="rr-hint">Fix any wrong match. Ignored responders still count in Survey Says! totals but never get quoted.</p>
          <ul className="rr-gmx-people" data-testid="gm-forms-respondents">
            {preview.respondents.map((r, i) => {
              const matched = r.matchedMemberId ? memberById.get(r.matchedMemberId) : undefined;
              const label = r.rawName || "(no name given)";
              const others = aliasesOf(r).filter((n) => n !== r.rawName);
              const state = r.ignored ? "ignored" : matched ? "matched" : "unmatched";
              return (
                <li key={`${r.rawName}-${i}`} className="rr-gmx-person" data-matched={Boolean(matched)} data-state={state}>
                  <span className="rr-gmx-person-name">
                    <span className="rr-gmx-person-label">{label}</span>
                    {r.submissions > 1 || others.length > 0 ? (
                      <small>
                        {r.submissions > 1 ? `${r.submissions} submissions merged` : null}
                        {r.submissions > 1 && others.length > 0 ? " · " : null}
                        {others.length > 0 ? `also: ${others.join(", ")}` : null}
                      </small>
                    ) : null}
                  </span>
                  <span className="rr-gmx-arrow" aria-hidden="true">
                    →
                  </span>
                  <select
                    className="rr-gmx-select"
                    aria-label={`Roster member for ${label}`}
                    value={r.ignored ? IGNORE : (matched?.id ?? "")}
                    disabled={busy || !r.rawName}
                    onChange={(e) => {
                      const v = e.target.value;
                      onAlias(r, v === IGNORE ? null : v);
                    }}
                  >
                    <option value="" disabled>
                      Unmatched: pick someone
                    </option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                    <option value={IGNORE}>Ignore (keep anonymous)</option>
                  </select>
                  <span className="rr-gmx-person-badge">
                    {r.ignored ? (
                      <ToyBadge variant="neutral">ignored</ToyBadge>
                    ) : matched ? (
                      <ToyBadge variant={r.confidence >= 1 ? "mint" : "sunbeam"}>{r.confidence >= 1 ? "exact" : "fuzzy"}</ToyBadge>
                    ) : (
                      <ToyBadge variant="coral">no match</ToyBadge>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {overrideGroups(overrides).length > 0 ? (
            <p className="rr-gmx-aliases">
              {overrideGroups(overrides).map((g) => (
                <button key={g.group} type="button" className="rr-chip" disabled={busy} onClick={() => onUndoAlias(g.group)}>
                  “{g.names.join(" / ")}” → {g.memberId ? (memberById.get(g.memberId)?.name ?? "someone") : "ignored"} ✕
                </button>
              ))}
            </p>
          ) : null}
        </ToyCard>

        <ToyCard padding="md" role="region" aria-label="Moderation">
          <nav className="rr-gmx-tabs" aria-label="Item types">
            {SECTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="rr-tab"
                data-active={section === s}
                aria-pressed={section === s}
                onClick={() => onSection(s)}
              >
                {SECTION_META[s].emoji} {SECTION_META[s].label}{" "}
                <span className="rr-gmx-count">
                  {counts[s]}/{draft[s].length}
                </span>
              </button>
            ))}
          </nav>
          {draft[section].length === 0 ? <p className="rr-hint">{SECTION_META[section].empty}</p> : null}
          {draft[section].length > 0 ? (
            <div className="rr-row rr-wrap rr-gmx-bulk">
              <button type="button" className="rr-link-button" onClick={() => dispatch({ type: "set-all", section, include: true })}>
                Include all
              </button>
              <button type="button" className="rr-link-button" onClick={() => dispatch({ type: "set-all", section, include: false })}>
                Exclude all
              </button>
            </div>
          ) : null}
          <ul className="rr-gmx-items" data-testid={`gm-forms-${section}`}>
            {section === "surveySays"
              ? draft.surveySays.map((s) => (
                  <li key={s.id} className="rr-gmx-item" data-included={s.include} data-item={s.id}>
                    <ItemHead
                      include={s.include}
                      label="Include"
                      onToggle={() => dispatch({ type: "toggle", section, id: s.id })}
                      prompt={s.prompt}
                      onPrompt={(value) => dispatch({ type: "edit", section, id: s.id, field: "prompt", value })}
                      meta={`${s.respondents} answered`}
                    />
                    <ol className="rr-gmx-answers">
                      {s.answers.map((a, i) => (
                        <li key={i} data-included={a.include}>
                          <input
                            type="checkbox"
                            checked={a.include}
                            aria-label={`Include answer ${a.label}`}
                            onChange={() => dispatch({ type: "toggle-answer", id: s.id, index: i })}
                          />
                          <input
                            className="rr-gmx-input"
                            value={a.label}
                            maxLength={140}
                            aria-label={`Answer ${i + 1}`}
                            onChange={(e) => dispatch({ type: "edit-answer", id: s.id, index: i, value: e.target.value })}
                          />
                          <b className="rr-gmx-votes">{a.count}</b>
                          {a.variants.length > 1 ? (
                            <small className="rr-gmx-variants">also: {a.variants.filter((v) => v !== a.label).slice(0, 3).join(", ")}</small>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </li>
                ))
              : section === "whoWroteThat"
                ? draft.whoWroteThat.map((w) => (
                    <li key={w.id} className="rr-gmx-item is-quote" data-included={w.include} data-item={w.id}>
                      <ItemHead
                        include={w.include}
                        label="Approve for TV"
                        onToggle={() => dispatch({ type: "toggle", section, id: w.id })}
                        prompt={w.prompt}
                        onPrompt={(value) => dispatch({ type: "edit", section, id: w.id, field: "prompt", value })}
                        meta={`by ${w.authorName}`}
                      />
                      <textarea
                        className="rr-gmx-quote"
                        value={w.quote}
                        rows={2}
                        maxLength={280}
                        aria-label={`Quote by ${w.authorName}`}
                        onChange={(e) => dispatch({ type: "edit", section, id: w.id, field: "quote", value: e.target.value })}
                      />
                      <p className="rr-gmx-decoys">Decoys: {w.decoyMemberIds.map(nameOf).join(", ") || "random roster members"}</p>
                    </li>
                  ))
                : draft.mostLikely.map((m) => (
                    <li key={m.id} className="rr-gmx-item" data-included={m.include} data-item={m.id}>
                      <ItemHead
                        include={m.include}
                        label="Include"
                        onToggle={() => dispatch({ type: "toggle", section, id: m.id })}
                        prompt={m.prompt}
                        onPrompt={(value) => dispatch({ type: "edit", section, id: m.id, field: "prompt", value })}
                        meta={`${m.votes.length} votes`}
                      />
                      <p className="rr-gmx-tally">
                        {m.tally.slice(0, 6).map((t) => (
                          <span key={t.memberId} className="rr-gmx-tally-chip">
                            {t.name} <b>×{t.count}</b>
                          </span>
                        ))}
                        {m.unmatched.length > 0 ? <small> · unmatched: {m.unmatched.slice(0, 3).join(", ")}</small> : null}
                      </p>
                    </li>
                  ))}
          </ul>
        </ToyCard>
      </div>

      <div className="rr-gmx-import" data-testid="gm-forms-import">
        <div>
          <p className="rr-gmx-import-line">
            <b>{counts.surveySays}</b> Survey Says · <b>{counts.whoWroteThat}</b> Who Wrote That?! · <b>{counts.mostLikely}</b> Most
            Likely To approved
          </p>
          <p className="rr-hint" style={{ margin: 0 }}>
            Replaces earlier Survey Says! / Who Wrote That?! imports. Saved only on this computer.
          </p>
          {problems.length > 0 || stale ? (
            <ul className="rr-gmx-problems" role="alert">
              {stale ? (
                <li data-testid="gm-forms-stale">
                  That roster change didn&apos;t preview, so this list still shows the old matches. Undo it (✕ on its chip) or load a
                  smaller CSV before importing.
                </li>
              ) : null}
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <ArcadeButton
          variant="coral"
          size="lg"
          loading={busy}
          disabled={!importEnabled({ busy, canImport, total, problems })}
          onClick={onImport}
        >
          ✅ Import Approved Items
        </ArcadeButton>
      </div>
      {summary ? (
        <p className="rr-gmx-summary" role="status" data-testid="gm-forms-summary">
          🎉 {summary}
        </p>
      ) : null}
    </>
  );
}

function ItemHead({
  include,
  label,
  onToggle,
  prompt,
  onPrompt,
  meta,
}: {
  include: boolean;
  label: string;
  onToggle: () => void;
  prompt: string;
  onPrompt: (value: string) => void;
  meta: string;
}) {
  return (
    <div className="rr-gmx-head">
      <label className="rr-gmx-check">
        <input type="checkbox" checked={include} onChange={onToggle} />
        <span>{label}</span>
      </label>
      <span className="rr-gmx-meta">{meta}</span>
      <textarea
        className="rr-gmx-input rr-gmx-prompt"
        value={prompt}
        rows={2}
        maxLength={280}
        aria-label="Prompt"
        onChange={(e) => onPrompt(e.target.value)}
      />
    </div>
  );
}

/** The Import button's gate: a current preview, something checked, nothing broken, nothing in flight. */
export function importEnabled({ busy, canImport, total, problems }: { busy: boolean; canImport: boolean; total: number; problems: string[] }): boolean {
  return canImport && !busy && total > 0 && problems.length === 0;
}
