import { useState } from "react";
import { ToyBadge } from "@rewind-rumble/design-system";
import { FEUD_BOARD_MAX_ANSWERS, type FamilyMember, type FeudBoardAnswer, type FeudBoardListItem, type FeudBoardsResponse, type PromptSubmission } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { boardProblem, pitchPoints } from "../../lib/feudBoards";
import { starterProblem } from "../../lib/sentenceStarters";

type Tool = "edit" | "starter" | "new" | "existing";
type Props = {
  api: ApiClient;
  prompt: PromptSubmission;
  members: FamilyMember[];
  onSaved: (p: PromptSubmission) => void;
};

function availableBoards(list: FeudBoardsResponse) {
  return list.boards.filter((b) => b.answers.length < FEUD_BOARD_MAX_ANSWERS && (b.source !== "builtin" || list.includeBuiltins));
}

// Keep the submitted row separate from the preview. Only this row is
// carried forward when another card changes the board before Save.
function withPromotion(board: FeudBoardListItem, added: FeudBoardAnswer) {
  const rows = board.answers.map((a) => ({ ...a }));
  for (let i = 0; i < added.points; i++) {
    const donor = rows.reduce((best, row) => row.points > best.points ? row : best);
    if (donor.points <= 1) break;
    donor.points--;
  }
  return [...rows, added];
}

// Cards share a client. Serialize their read/merge/write so two Save clicks
// cannot both read the same board while the first update is in flight.
const pendingPromotion = new WeakMap<ApiClient, Promise<void>>();

function promote(api: ApiClient, boardId: string, added: FeudBoardAnswer) {
  const previous = pendingPromotion.get(api) ?? Promise.resolve();
  const save = previous.then(async () => {
    const boards = availableBoards(await api.gm.listFeudBoards());
    const latest = boards.find((b) => b.id === boardId);
    if (!latest) return { boards, issue: "This board is full or no longer available. Choose another board." };
    const answers = withPromotion(latest, added);
    const issue = boardProblem(latest.prompt, answers);
    if (issue) return { boards, issue };
    const updated = await api.gm.updateFeudBoard(boardId, { answers });
    return { boards: availableBoards(updated), issue: null };
  });
  // A failed request belongs to its own card and must not block the next one.
  pendingPromotion.set(api, save.then(() => undefined, () => undefined));
  return save;
}

export function PromptTools({ api, prompt, members, onSaved }: Props) {
  const [tool, setTool] = useState<Tool | null>(null);
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [about, setAbout] = useState("");
  const [boards, setBoards] = useState<FeudBoardListItem[]>([]);
  const [boardId, setBoardId] = useState("");
  const [draft, setDraft] = useState<FeudBoardAnswer[]>([]);
  const [added, setAdded] = useState<FeudBoardAnswer>({ label: "", points: 1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [made, setMade] = useState(false);

  function open(next: Tool) {
    setError("");
    setText(prompt.promptText);
    setAnswer(prompt.answerText);
    setAbout(prompt.aboutMemberId ?? "");
    setTool(next);
    setBoardId("");
    if (next === "new") {
      setSent(false);
      setDraft(pitchPoints(4).map((points, i) => ({ points, label: i === 0 ? prompt.answerText : "" })));
    }
  }

  function selectBoard(board: FeudBoardListItem) {
    setBoardId(board.id);
    setError("");
    setAdded({ label: prompt.answerText, points: 1 });
  }

  async function existing() {
    setBusy(true);
    setError("");
    try {
      const list = await api.gm.listFeudBoards();
      const available = availableBoards(list);
      setBoards(available);
      setTool("existing");
      setBoardId("");
      if (available.length) selectBoard(available[0]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const feud = tool === "new" || tool === "existing";
  const selected = boards.find((b) => b.id === boardId);
  const answers = tool === "existing" ? (selected ? withPromotion(selected, added) : []) : draft;
  const problem = tool === "existing" && !selected ? (boards.length ? "Choose a board." : "No boards have room for another answer.")
    : feud ? boardProblem(selected?.prompt ?? text, answers) : tool === "starter" ? starterProblem(text) : null;

  function changeRow(index: number, patch: Partial<FeudBoardAnswer>) {
    setError("");
    if (tool === "existing") setAdded({ ...added, ...patch });
    else setDraft(draft.map((row, j) => index === j ? { ...row, ...patch } : row));
  }

  async function save() {
    if (!tool || problem || busy) return;
    setBusy(true);
    setError("");
    try {
      if (tool === "edit") {
        onSaved(await api.gm.moderatePrompt(prompt.id, { promptText: text, answerText: answer, aboutMemberId: about || null }));
      } else if (tool === "starter") {
        await api.gm.createSentenceStarter({ text });
        setMade(true);
      } else {
        if (tool === "existing") {
          const result = await promote(api, boardId, added);
          setBoards(result.boards);
          if (result.issue) {
            if (!result.boards.some((b) => b.id === boardId)) setBoardId("");
            setError(result.issue);
            return;
          }
        } else {
          await api.gm.createFeudBoard({ prompt: text, answers });
        }
        setSent(true);
      }
      setTool(null);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  return <div className="rr-stack">
    <p className="rr-hint">{prompt.promptText}</p>
    {sent && <ToyBadge variant="mint">✅ Added to Family Feud</ToyBadge>}
    {made && <ToyBadge variant="mint">✅ Added to Sentence Starters</ToyBadge>}
    {!tool ? <div className="rr-row rr-wrap">
      <button type="button" className="rr-link-button" onClick={() => open("edit")}>✏️ Edit</button>
      <button type="button" className="rr-link-button" onClick={() => open("new")}>🔔 Send to Family Feud</button>
      <button type="button" className="rr-link-button" onClick={() => open("starter")}>📝 Make Sentence Starter</button>
    </div> : <fieldset className="rr-stack rr-prompt-tools" disabled={busy}>
      {feud && <div className="rr-row rr-wrap">
        <button type="button" className="rr-tab" data-active={tool === "new"} onClick={() => open("new")}>Create new board</button>
        <button type="button" className="rr-tab" data-active={tool === "existing"} onClick={existing}>Add to existing board</button>
      </div>}
      {tool === "existing" ? <label className="rr-label">Board
        <select className="rr-input rr-select" value={boardId} onChange={(e) => {
          const board = boards.find((b) => b.id === e.target.value);
          if (board) selectBoard(board);
        }}>
          {!boardId && <option value="" disabled>Choose a board</option>}
          {boards.map((b) => <option key={b.id} value={b.id}>{b.prompt}</option>)}
        </select>
      </label> : <label className="rr-label">{tool === "starter" ? "Sentence starter" : "Prompt"}
        <textarea className="rr-input" value={text} onChange={(e) => setText(e.target.value)} />
      </label>}
      {tool === "starter" && <small>Include ____ where players fill in the blank</small>}
      {tool === "edit" && <>
        <label className="rr-label">Answer<textarea className="rr-input" value={answer} onChange={(e) => setAnswer(e.target.value)} /></label>
        <label className="rr-label">About
          <select className="rr-input rr-select" value={about} onChange={(e) => setAbout(e.target.value)}>
            <option value="">No one selected</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
      </>}
      {feud && answers.map((a, i) => <div className="rr-row" key={i}>
        <input className="rr-input" aria-label={`Answer ${i + 1}`} placeholder={`Answer ${i + 1}`} value={a.label}
          readOnly={tool === "existing" && i < answers.length - 1}
          onChange={(e) => changeRow(i, { label: e.target.value })} />
        <input className="rr-input" aria-label={`Points ${i + 1}`} type="number" min={1} max={100} value={a.points}
          readOnly={tool === "existing" && i < answers.length - 1}
          onChange={(e) => changeRow(i, { points: Number(e.target.value) })} />
      </div>)}
      {problem && <small>{problem}</small>}
      <div className="rr-row">
        <button type="button" className="rr-tab" disabled={!!problem} onClick={save}>Save</button>
        <button type="button" className="rr-link-button" onClick={() => { setTool(null); setError(""); }}>Cancel</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </fieldset>}
  </div>;
}
