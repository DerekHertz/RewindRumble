import { useState } from "react";
import { ToyBadge } from "@rewind-rumble/design-system";
import { FEUD_BOARD_MAX_ANSWERS, type FamilyMember, type FeudBoardListItem, type PromptSubmission } from "@rewind-rumble/protocol";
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

export function PromptTools({ api, prompt, members, onSaved }: Props) {
  const [tool, setTool] = useState<Tool | null>(null);
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [about, setAbout] = useState("");
  const [boards, setBoards] = useState<FeudBoardListItem[]>([]);
  const [boardId, setBoardId] = useState("");
  const [answers, setAnswers] = useState<FeudBoardListItem["answers"]>([]);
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
    if (next === "new") {
      setBoardId("");
      setAnswers(pitchPoints(4).map((points, i) => ({ points, label: i === 0 ? prompt.answerText : "" })));
    }
  }

  function selectBoard(board: FeudBoardListItem) {
    setBoardId(board.id);
    setText(board.prompt);
    // Reserve a point from the largest row, leaving the total at 100 for editing.
    const highest = Math.max(...board.answers.map((a) => a.points));
    const donor = board.answers.findIndex((a) => a.points === highest);
    setAnswers([...board.answers.map((a, i) => i === donor ? { ...a, points: a.points - 1 } : a),
      { label: prompt.answerText, points: 1 }]);
  }

  async function existing() {
    setBusy(true);
    setError("");
    try {
      const list = await api.gm.listFeudBoards();
      const available = list.boards.filter((b) => b.answers.length < FEUD_BOARD_MAX_ANSWERS && (b.source !== "builtin" || list.includeBuiltins));
      setBoards(available);
      setTool("existing");
      setBoardId("");
      setAnswers([]);
      if (available.length) selectBoard(available[0]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const feud = tool === "new" || tool === "existing";
  const problem = tool === "existing" && !boardId ? "No boards have room for another answer."
    : feud ? boardProblem(text, answers) : tool === "starter" ? starterProblem(text) : null;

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
        if (tool === "existing") await api.gm.updateFeudBoard(boardId, { answers });
        else await api.gm.createFeudBoard({ prompt: text, answers });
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
        <select className="rr-input rr-select" value={boardId} onChange={(e) => selectBoard(boards[e.target.selectedIndex])}>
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
          onChange={(e) => setAnswers(answers.map((row, j) => i === j ? { ...row, label: e.target.value } : row))} />
        <input className="rr-input" aria-label={`Points ${i + 1}`} type="number" min={1} max={100} value={a.points}
          onChange={(e) => setAnswers(answers.map((row, j) => i === j ? { ...row, points: Number(e.target.value) } : row))} />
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
