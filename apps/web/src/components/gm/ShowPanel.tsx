import { useEffect, useState } from "react";
import { JEOPARDY_VALUES, type CustomBoard, type CustomClue, type ShowLineup } from "@rewind-rumble/protocol";
import { friendlyError } from "../../api/client";
import type { GmPanelProps } from "./RosterPanel";
import "./showPanel.css";

export function Lineup({ acts }: ShowLineup) {
  return (
    <section className="rr-lineup">
      <h2>Show Lineup</h2>
      {acts.map((act) => (
        <details key={act.title}>
          <summary>{act.title} · {act.roundCount} {act.roundCount === 1 ? "round" : "rounds"}</summary>
          <ol>{act.rounds.map(({ kind, title }, i) => <li key={i}><b>{kind.replaceAll("_", " ")}</b> · {title}</li>)}</ol>
        </details>
      ))}
    </section>
  );
}

export function ShowPanel({ api, overview }: GmPanelProps) {
  const [lineup, setLineup] = useState<ShowLineup>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    api.gm.lineup?.().then((data) => {
      if (current) { setLineup(data); setError(""); }
    }, (e) => { if (current) setError(friendlyError(e)); });
    return () => { current = false; };
  }, [api, overview, revision]);
  if (!api.gm.lineup) return <p>Show Lineup is available on the game server.</p>;
  return (
    <div className="rr-show-panel">
      {error && <p role="alert">{error}</p>}
      {lineup ? <Lineup {...lineup} /> : !error && <p>Loading lineup…</p>}
      <section>
        <h2>Personal Jeopardy Board Editor</h2>
        {overview.blindBoxMode ? (
          <p>Blind Box is on. Turn it off in Moderation to view and edit clue answers.</p>
        ) : editing ? (
          <BoardEditor api={api} overview={overview} saved={() => setRevision((n) => n + 1)} />
        ) : <button className="rr-tab" onClick={() => setEditing(true)}>Edit board and answers</button>}
      </section>
    </div>
  );
}

const themes = ["Tiny Menaces", "Don't Tell Grandma", "Who Got Roasted?", "Wait, Who?"];

export function resizeBoard(board: CustomBoard, cols: number, rows: number): CustomBoard {
  return { categories: Array.from({ length: cols }, (_, i) => ({
    title: board.categories[i]?.title ?? themes[i] ?? "",
    clues: Array.from({ length: rows }, (_, j) => board.categories[i]?.clues[j] ?? { clue: "", answer: "" }),
  })) };
}

export function BoardEditor({ api, overview, saved }: Pick<GmPanelProps, "api" | "overview"> & { saved: () => void }) {
  const [board, setBoard] = useState<CustomBoard>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    api.gm.jeopardyBoard?.().then((data) => {
      if (current) setBoard(data.categories.length ? data : resizeBoard(data, 4, 4));
    }, (e) => { if (current) setStatus(friendlyError(e)); });
    return () => { current = false; };
  }, [api]);
  if (!board) return <p role="status">{status || "Loading board…"}</p>;
  const cols = board.categories.length;
  const rows = board.categories[0].clues.length;
  function edit(change: (draft: CustomBoard) => void) {
    if (!board) return;
    const draft = structuredClone(board);
    change(draft);
    setBoard(draft);
    setStatus("");
  }
  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (!api.gm.saveJeopardyBoard || busy) return;
      setBusy(true);
      try {
        setBoard(await api.gm.saveJeopardyBoard(board));
        setStatus("Saved for the next show.");
        saved();
      } catch (e) { setStatus(friendlyError(e)); }
      finally { setBusy(false); }
    }}>
      <p>Choose 3–5 categories and 3–4 rows. Saving replaces the automatic board for future shows.</p>
      <fieldset disabled={busy}>
        <label>Categories <select value={cols} onChange={(e) => { setStatus(""); setBoard(resizeBoard(board, Number(e.target.value), rows)); }}>
          {[3, 4, 5].map((n) => <option key={n}>{n}</option>)}
        </select></label>
        <label>Rows <select value={rows} onChange={(e) => { setStatus(""); setBoard(resizeBoard(board, cols, Number(e.target.value))); }}>
          {[3, 4].map((n) => <option key={n}>{n}</option>)}
        </select></label>
        {board.categories.map((category, i) => (
          <fieldset key={i}>
            <legend>Category {i + 1}</legend>
            <input aria-label={`Category ${i + 1} title`} required maxLength={60} value={category.title}
              onChange={(e) => edit((b) => { b.categories[i].title = e.target.value; })} />
            {category.clues.map((clue, j) => {
              const update = (fields: Partial<CustomClue>) => edit((b) => { Object.assign(b.categories[i].clues[j], fields); });
              return <fieldset className="rr-clue" key={j}>
                <legend>${JEOPARDY_VALUES[j]}</legend>
                <label>Clue<textarea required maxLength={220} value={clue.clue} onChange={(e) => update({ clue: e.target.value })} /></label>
                <label>Answer<input required maxLength={160} value={clue.answer} onChange={(e) => update({ answer: e.target.value })} /></label>
                <label>Nominated by<input maxLength={80} value={clue.nominatorName ?? ""} onChange={(e) => update({ nominatorName: e.target.value || undefined })} /></label>
                <label>Subject<select value={clue.subjectMemberId ?? ""} onChange={(e) => update({ subjectMemberId: e.target.value || undefined })}>
                  <option value="">No player</option>
                  {overview.members.map((m) => <option key={m.id} value={m.id}>{m.nickname || m.name}</option>)}
                </select></label>
                <label>Media<select value={clue.mediaId ?? ""} onChange={(e) => update({ mediaId: e.target.value || undefined })}>
                  <option value="">No media</option>
                  {overview.media.filter((m) => m.status === "approved").map((m) => <option key={m.id} value={m.id}>{m.memberName} · {m.id}</option>)}
                </select></label>
                <label>Source prompt<select value={clue.promptId ?? ""} onChange={(e) => update({ promptId: e.target.value || undefined })}>
                  <option value="">No link</option>
                  {overview.prompts.filter((p) => p.status === "approved").map((p) => <option key={p.id} value={p.id}>{p.memberName} · {p.answerText}</option>)}
                </select></label>
              </fieldset>;
            })}
          </fieldset>
        ))}
        <button type="submit" className="rr-tab">Save board</button>
      </fieldset>
      <p role="status">{status}</p>
    </form>
  );
}
