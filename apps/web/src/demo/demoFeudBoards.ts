/** DER-76: the demo backend's Family Feud boards (GM Studio list + /submit pitches), in memory. */
import type {
  CreateFeudBoardRequest,
  FeudBoard,
  FeudBoardListItem,
  FeudBoardsResponse,
  PitchFeudBoardRequest,
  UpdateFeudBoardRequest,
} from "@rewind-rumble/protocol";
import demoBoards from "../../../../content/demo/feud-boards.json";
import { ApiError } from "../api/client";
import { boardProblem, pitchAnswers, pitchPoints, pitchProblem, rankBoard } from "../lib/feudBoards";

/** Mirrors `MAX_PITCHES_PER_MEMBER`. */
const MAX_PITCHES = 5;

export interface DemoFeudDeps {
  memberName: (id: string) => string | undefined;
  iso: () => string;
  nextId: (prefix: string) => string;
}

export class DemoFeudBoards {
  private boards: FeudBoard[] = [];
  /** DER-181: the built-ins switch (the demo lists no built-in boards, so only the switch itself changes). */
  private includeBuiltins = true;
  constructor(private readonly deps: DemoFeudDeps) {}

  list(): FeudBoardsResponse {
    const order = { player: 0, gm: 1, builtin: 2 } as const;
    const boards: FeudBoardListItem[] = [...this.boards]
      .sort((a, b) => order[a.source] - order[b.source])
      .map((b) => ({ ...structuredClone(b), authorName: b.authorMemberId ? this.deps.memberName(b.authorMemberId) : undefined }));
    return { boards, includeBuiltins: this.includeBuiltins };
  }

  setIncludeBuiltins(include: boolean): FeudBoardsResponse {
    this.includeBuiltins = include;
    return this.list();
  }

  create(req: CreateFeudBoardRequest): FeudBoardsResponse {
    const bad = boardProblem(req.prompt, req.answers);
    if (bad) throw new ApiError(400, "invalid_input", bad);
    this.boards.push({ id: this.deps.nextId("feud-gm"), prompt: req.prompt.trim(), answers: rankBoard(req.answers), source: "gm", approved: true, updatedAt: this.deps.iso() });
    return this.list();
  }

  update(id: string, req: UpdateFeudBoardRequest): FeudBoardsResponse {
    const b = this.find(id);
    const prompt = req.prompt ?? b.prompt;
    const answers = req.answers ?? b.answers;
    if (req.prompt !== undefined || req.answers !== undefined) {
      const bad = boardProblem(prompt, answers);
      if (bad) throw new ApiError(400, "invalid_input", bad);
    }
    Object.assign(b, { prompt: prompt.trim(), answers: rankBoard(answers), updatedAt: this.deps.iso() });
    if (req.approved !== undefined) b.approved = req.approved;
    return this.list();
  }

  remove(id: string): FeudBoardsResponse {
    this.find(id);
    this.boards = this.boards.filter((b) => b.id !== id);
    return this.list();
  }

  mine(memberId: string): FeudBoard[] {
    return structuredClone(this.boards.filter((b) => b.source === "player" && b.authorMemberId === memberId));
  }

  pitch(memberId: string, req: PitchFeudBoardRequest): FeudBoard {
    if (this.mine(memberId).length >= MAX_PITCHES) throw new ApiError(409, "feud_pitch_limit", `You can pitch up to ${MAX_PITCHES} boards`);
    const board: FeudBoard = { id: this.deps.nextId("feud-pitch"), ...this.pitchFields(req), source: "player", authorMemberId: memberId, approved: false, updatedAt: this.deps.iso() };
    this.boards.push(board);
    return structuredClone(board);
  }

  updatePitch(memberId: string, id: string, req: PitchFeudBoardRequest): FeudBoard {
    const b = this.ownPitch(memberId, id);
    Object.assign(b, this.pitchFields(req), { approved: false, updatedAt: this.deps.iso() });
    return structuredClone(b);
  }

  deletePitch(memberId: string, id: string): void {
    this.ownPitch(memberId, id);
    this.boards = this.boards.filter((b) => b.id !== id);
  }

  /**
   * Mirrors `POST /api/gm/seed-demo`, which replaces the whole book with the demo pack's
   * `feud-boards.json`: every old board and pitch goes, and the pack's sample pitches (Zoe's) come back for the
   * freshly seeded roster. A pitch whose author isn't on the roster is skipped.
   */
  seed(): void {
    this.includeBuiltins = true;
    this.boards = (demoBoards.boards as FeudBoard[])
      .filter((b) => !b.authorMemberId || this.deps.memberName(b.authorMemberId) !== undefined)
      .filter((b) => boardProblem(b.prompt, b.answers) === null)
      .map((b) => ({ ...structuredClone(b), updatedAt: this.deps.iso() }));
  }

  forgetMember(memberId: string): void {
    this.boards = this.boards.filter((b) => b.authorMemberId !== memberId);
  }

  private pitchFields(req: PitchFeudBoardRequest): Pick<FeudBoard, "prompt" | "answers"> {
    const bad = pitchProblem(req.prompt, req.answers);
    if (bad) throw new ApiError(400, "invalid_input", bad);
    const labels = pitchAnswers(req.answers);
    const points = pitchPoints(labels.length);
    return { prompt: req.prompt.trim(), answers: labels.map((label, i) => ({ label, points: points[i] })) };
  }

  private ownPitch(memberId: string, id: string): FeudBoard {
    const b = this.boards.find((x) => x.id === id && x.source === "player" && x.authorMemberId === memberId);
    if (!b) throw new ApiError(404, "not_found", "Not found");
    return b;
  }

  private find(id: string): FeudBoard {
    const b = this.boards.find((x) => x.id === id);
    if (!b) throw new ApiError(404, "not_found", "Not found");
    return b;
  }
}
