/**
 * GM Studio → 📋 Google Forms: drop or paste a Google Forms CSV, preview it on the server (nothing
 * is written), vet every quote / answer cluster / Most Likely tally, then import ONLY the checked
 * items into the local, gitignored data directory (D-27).
 */
import { useCallback, useState, type DragEvent } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, FormsCsvPreview, SpiceLevel } from "@rewind-rumble/protocol";
import presets from "../../../../../content/survey-presets.json";
import { friendlyError } from "../../api/client";
import type { GmFeudApi } from "./gmFeudApi";
import {
  applyAliasOverrides,
  buildImportRequest,
  draftFromPreview,
  draftProblems,
  importSummary,
  includedCounts,
  workbenchReducer,
  type AliasOverrides,
  type WorkbenchAction,
  type WorkbenchDraft,
  type WorkbenchSection,
} from "./formsWorkbench";

/** Google Forms prompt ideas, per spice, from the shared prompt bank. */
const STARTERS: Record<SpiceLevel, string[]> = presets.formsStarters;

const MAX_CSV_BYTES = 2 * 1024 * 1024;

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
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<AliasOverrides>({});
  const [preview, setPreview] = useState<FormsCsvPreview | null>(null);
  const [draft, setDraft] = useState<WorkbenchDraft | null>(null);
  const [section, setSection] = useState<WorkbenchSection>("surveySays");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [loaderOpen, setLoaderOpen] = useState(true);

  const runPreview = useCallback(
    async (text: string, nextOverrides: AliasOverrides) => {
      setBusy(true);
      setError(null);
      setSummary(null);
      try {
        const nameCol = preview?.columns.find((c) => c.kind === "name")?.index;
        const body = nameCol === undefined ? text : applyAliasOverrides(text, nameCol, nextOverrides);
        const p = await feudApi.previewFormsCsv(body);
        setPreview(p);
        setDraft(draftFromPreview(p));
        setOverrides(nameCol === undefined ? {} : nextOverrides);
        setLoaderOpen(false);
      } catch (e) {
        setError(friendlyError(e));
      } finally {
        setBusy(false);
      }
    },
    [feudApi, preview],
  );

  const readFile = (file: File) => {
    if (file.size > MAX_CSV_BYTES) {
      setError("That CSV is over 2 MB. Export just the form responses sheet.");
      return;
    }
    void file.text().then((text) => {
      setCsv(text);
      setFileName(file.name);
      setPreview(null);
      setDraft(null);
      setOverrides({});
    });
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  };

  const doImport = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const res = await feudApi.importFormsCsv(buildImportRequest(draft));
      setSummary(importSummary(res));
      play("success");
      onImported?.();
    } catch (e) {
      setError(friendlyError(e));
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

  return (
    <div className="rr-gmx" data-testid="gm-forms-workbench">
      {preview && !loaderOpen ? (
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
                <span className="rr-gmx-drop-sub">UTF-8, up to 2 MB. Email and phone columns are skipped automatically.</span>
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
                onChange={(e) => {
                  setCsv(e.target.value);
                  setFileName(null);
                }}
              />
              <div className="rr-row rr-wrap">
                <ArcadeButton variant="sky" loading={busy && !draft} disabled={busy || !csv.trim()} onClick={() => void runPreview(csv, {})}>
                  🔍 Preview CSV
                </ArcadeButton>
                {preview ? <ToyBadge variant="mint">Preview only: nothing saved yet</ToyBadge> : null}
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

      {preview && draft ? (
        <WorkbenchPreview
          preview={preview}
          draft={draft}
          members={members}
          overrides={overrides}
          section={section}
          busy={busy}
          summary={summary}
          onSection={setSection}
          dispatch={(action) => {
            setSummary(null);
            setDraft((d) => (d ? workbenchReducer(d, action) : d));
          }}
          onAlias={(rawName, memberName) => void runPreview(csv, { ...overrides, [rawName]: memberName })}
          onUndoAlias={(rawName) => {
            const next = { ...overrides };
            delete next[rawName];
            void runPreview(csv, next);
          }}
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
  onSection: (s: WorkbenchSection) => void;
  dispatch: (a: WorkbenchAction) => void;
  /** `memberName` `""` ignores the responder. */
  onAlias: (rawName: string, memberName: string) => void;
  onUndoAlias: (rawName: string) => void;
  onImport: () => void;
}

export function WorkbenchPreview(props: WorkbenchPreviewProps) {
  const { preview, draft, members, overrides, section, busy, summary, onSection, dispatch, onAlias, onUndoAlias, onImport } = props;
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
              return (
                <li key={`${r.rawName}-${i}`} className="rr-gmx-person" data-matched={Boolean(matched)}>
                  <span className="rr-gmx-person-name">
                    {label}
                    {r.submissions > 1 ? <small> · {r.submissions} submissions merged</small> : null}
                  </span>
                  <span className="rr-gmx-arrow" aria-hidden="true">
                    →
                  </span>
                  <select
                    className="rr-gmx-select"
                    aria-label={`Roster member for ${label}`}
                    value={matched?.id ?? ""}
                    disabled={busy || !r.rawName}
                    onChange={(e) => {
                      const v = e.target.value;
                      onAlias(r.rawName, v === IGNORE ? "" : (memberById.get(v)?.name ?? ""));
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
                  {matched ? (
                    <ToyBadge variant={r.confidence >= 1 ? "mint" : "sunbeam"}>{r.confidence >= 1 ? "exact" : "fuzzy"}</ToyBadge>
                  ) : (
                    <ToyBadge variant="coral">no match</ToyBadge>
                  )}
                </li>
              );
            })}
          </ul>
          {Object.keys(overrides).length > 0 ? (
            <p className="rr-gmx-aliases">
              {Object.entries(overrides).map(([raw, name]) => (
                <button key={raw} type="button" className="rr-chip" disabled={busy} onClick={() => onUndoAlias(raw)}>
                  “{raw}” → {name || "ignored"} ✕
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
          {problems.length > 0 ? (
            <ul className="rr-gmx-problems" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <ArcadeButton variant="coral" size="lg" loading={busy} disabled={busy || total === 0 || problems.length > 0} onClick={onImport}>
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
      <input className="rr-gmx-input rr-gmx-prompt" value={prompt} maxLength={280} aria-label="Prompt" onChange={(e) => onPrompt(e.target.value)} />
      <span className="rr-gmx-meta">{meta}</span>
    </div>
  );
}
