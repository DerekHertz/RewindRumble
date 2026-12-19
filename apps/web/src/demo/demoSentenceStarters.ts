/** DER-79: the demo backend's Finish the Sentence starters (GM Studio list + /submit pitches), in memory. */
import {
  SENTENCE_STARTER_PITCH_LIMIT,
  type SentenceStarter,
  type SentenceStarterListItem,
  type SentenceStarterRequest,
  type SentenceStartersResponse,
  type UpdateSentenceStarterRequest,
} from "@rewind-rumble/protocol";
import { ApiError } from "../api/client";
import { builtinStarters, normalizeStarter, starterProblem } from "../lib/sentenceStarters";

/** Mirrors `MAX_CUSTOM_STARTERS`. */
const MAX_CUSTOM = 80;

export interface DemoStarterDeps {
  memberName: (id: string) => string | undefined;
  iso: () => string;
  nextId: (prefix: string) => string;
}

export class DemoSentenceStarters {
  /** GM-made and player-pitched starters, oldest first. */
  private starters: SentenceStarter[] = [];
  /** Edited or toggled built-ins (same id as the built-in). */
  private overrides: SentenceStarter[] = [];
  /** DER-181: the built-ins switch. */
  private includeBuiltins = true;
  constructor(private readonly deps: DemoStarterDeps) {}

  list(): SentenceStartersResponse {
    const builtins = builtinStarters().map((b) => {
      const o = this.overrides.find((x) => x.id === b.id);
      return o ? { ...o, source: b.source, spice: b.spice } : b;
    });
    const starters: SentenceStarterListItem[] = [...builtins, ...this.starters].map((s) => ({
      ...structuredClone(s),
      authorName: s.authorMemberId ? this.deps.memberName(s.authorMemberId) : undefined,
      edited: s.source === "builtin" && this.overrides.some((o) => o.id === s.id),
    }));
    return { starters, includeBuiltins: this.includeBuiltins };
  }

  setIncludeBuiltins(include: boolean): SentenceStartersResponse {
    this.includeBuiltins = include;
    return this.list();
  }

  create(req: SentenceStarterRequest): SentenceStartersResponse {
    const text = this.valid(req.text);
    if (this.starters.length >= MAX_CUSTOM) throw new ApiError(409, "sentence_starter_limit", `At most ${MAX_CUSTOM} custom starters`);
    this.starters.push({ id: this.deps.nextId("gm"), text, source: "gm", approved: true, updatedAt: this.deps.iso() });
    return this.list();
  }

  update(id: string, req: UpdateSentenceStarterRequest): SentenceStartersResponse {
    const text = req.text === undefined ? undefined : this.valid(req.text);
    const current = this.list().starters.find((s) => s.id === id);
    if (!current) throw new ApiError(404, "not_found", "Not found");
    const next: SentenceStarter = {
      id: current.id,
      text: text ?? current.text,
      source: current.source,
      ...(current.spice ? { spice: current.spice } : {}),
      ...(current.authorMemberId ? { authorMemberId: current.authorMemberId } : {}),
      approved: req.approved ?? current.approved,
      updatedAt: this.deps.iso(),
    };
    if (next.source === "builtin") {
      this.overrides = [...this.overrides.filter((o) => o.id !== id), next];
    } else {
      this.starters = this.starters.map((s) => (s.id === id ? next : s));
    }
    return this.list();
  }

  remove(id: string): SentenceStartersResponse {
    const before = this.starters.length + this.overrides.length;
    this.starters = this.starters.filter((s) => s.id !== id);
    this.overrides = this.overrides.filter((s) => s.id !== id);
    if (this.starters.length + this.overrides.length === before && !builtinStarters().some((b) => b.id === id)) {
      throw new ApiError(404, "not_found", "Not found");
    }
    return this.list();
  }

  mine(memberId: string): SentenceStarter[] {
    return structuredClone(this.starters.filter((s) => s.authorMemberId === memberId));
  }

  pitch(memberId: string, req: SentenceStarterRequest): SentenceStarter {
    const text = this.valid(req.text);
    if (this.mine(memberId).length >= SENTENCE_STARTER_PITCH_LIMIT) {
      throw new ApiError(409, "sentence_starter_pitch_limit", `You can pitch up to ${SENTENCE_STARTER_PITCH_LIMIT} starters`);
    }
    if (this.starters.length >= MAX_CUSTOM) throw new ApiError(409, "sentence_starter_limit", "The Finish the Sentence box is full");
    const starter: SentenceStarter = { id: this.deps.nextId("pitch"), text, source: "player", authorMemberId: memberId, approved: false, updatedAt: this.deps.iso() };
    this.starters.push(starter);
    return structuredClone(starter);
  }

  updatePitch(memberId: string, id: string, req: SentenceStarterRequest): SentenceStarter {
    const text = this.valid(req.text);
    const s = this.own(memberId, id);
    Object.assign(s, { text, approved: false, updatedAt: this.deps.iso() });
    return structuredClone(s);
  }

  deletePitch(memberId: string, id: string): void {
    this.own(memberId, id);
    this.starters = this.starters.filter((s) => s.id !== id);
  }

  /** Mirrors `POST /api/gm/seed-demo`: a fresh book (built-ins only, switched on). */
  seed(): void {
    this.starters = [];
    this.overrides = [];
    this.includeBuiltins = true;
  }

  forgetMember(memberId: string): void {
    this.starters = this.starters.filter((s) => s.authorMemberId !== memberId);
  }

  private valid(text: string): string {
    const bad = starterProblem(text);
    if (bad) throw new ApiError(400, "invalid_sentence_starter", bad);
    return normalizeStarter(text);
  }

  private own(memberId: string, id: string): SentenceStarter {
    const s = this.starters.find((x) => x.id === id && x.authorMemberId === memberId);
    if (!s) throw new ApiError(404, "not_found", "Not found");
    return s;
  }
}
