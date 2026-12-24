/**
 * In-memory "Local Demo Mode" backend. Implements the exact same `ApiClient` interface as the
 * HTTP client and mimics the Rust server's rules (blind-drop isolation, 404 on foreign items,
 * quotas, size limits) so /submit and /gm/studio can be clicked through without the server.
 * Data lives only in this browser tab and resets on reload.
 */
import type {
  AssignedAct,
  ChatStatsSummary,
  CreateMemberRequest,
  CreatePromptRequest,
  FamilyMember,
  GmStudioOverview,
  InviteRecord,
  ModerateItemRequest,
  PromptCategory,
  PromptSubmission,
  SaveSurveyQuestionsRequest,
  SubmissionItem,
  SubmitSessionResponse,
  SurveyAnswer,
  SurveyPresetId,
  SurveyQuestion,
  ToyColorId,
  ToyHatId,
  UpdateAvatarRequest,
  UpsertSurveyAnswerRequest,
} from "@rewind-rumble/protocol";
import { FEUD_BOARD_MAX_ANSWERS, parseNickname, previewFeudAnswer } from "@rewind-rumble/protocol";
import demoFamily from "../../../../content/demo/family.json";
import { ApiError, type ApiClient, type GmSettingsRequest, type ParseChatInput, type UploadMediaInput } from "../api/client";
import { answerProblem, normalizeAnswer, pruneAnswers, surveyPreset, SurveyRuleError, validateQuestions } from "../lib/survey";
import { MAX_FEUD_ANSWER_CHARS } from "../lib/feudBoards";
import { DemoBingo } from "./demoBingo";
import { DemoFeudBoards } from "./demoFeudBoards";
import { DemoSentenceStarters } from "./demoSentenceStarters";
import { summarizeChat } from "./demoChatParser";

export const DEMO_LIMITS: SubmitSessionResponse["limits"] = {
  maxPhotoBytes: 20 * 1024 * 1024,
  maxVideoBytes: 100 * 1024 * 1024,
  maxItemsPerMember: 15,
};
const MAX_SELFIE_BYTES = 10 * 1024 * 1024;

const COLOR_CYCLE: ToyColorId[] = ["coral", "sunbeam", "mint", "sky", "lavender", "peach", "berry", "tangerine"];
const HATS: ToyHatId[] = ["none", "crown", "beanie", "chef", "cone", "sunglasses", "party", "cat-ears"];

interface DemoState {
  eventTitle: string;
  year: number;
  blindBoxMode: boolean;
  lanSubmitBaseUrl: string;
  tunnelSubmitBaseUrl: string | null;
  members: FamilyMember[];
  invites: InviteRecord[];
  media: SubmissionItem[];
  prompts: PromptSubmission[];
  chatStats: ChatStatsSummary | null;
  surveyQuestions: SurveyQuestion[];
  surveyAnswers: SurveyAnswer[];
}

export interface DemoStoreOptions {
  now?: () => Date;
  objectUrl?: (blob: Blob) => string;
  randomToken?: () => string;
  lanSubmitBaseUrl?: string;
  /** Seed the fictional demo family on creation (default true). */
  seed?: boolean;
  /** Add a few generated sample photos & prompts so the moderation queue isn't empty (default true). */
  sampleContent?: boolean;
}

function defaultToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function defaultObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob);
}

function notFound(): never {
  throw new ApiError(404, "not_found", "Not found");
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "member"
  );
}

const isColor = (v: unknown): v is ToyColorId => COLOR_CYCLE.includes(v as ToyColorId);
const isHat = (v: unknown): v is ToyHatId => HATS.includes(v as ToyHatId);

function guessMime(blob: Blob, fileName?: string): string {
  if (blob.type) return blob.type;
  const ext = (fileName ?? (blob as Partial<File>).name ?? "").split(".").pop()?.toLowerCase();
  const map: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    heic: "image/heic",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
  };
  return (ext && map[ext]) || "application/octet-stream";
}

const ALLOWED_MEDIA = /^(image\/(jpeg|png|webp|heic|heif)|video\/(mp4|quicktime|webm))$/;

function sampleSvg(label: string, emoji: string, bg: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480"><rect width="640" height="480" fill="${bg}"/><circle cx="520" cy="90" r="60" fill="#FFF8EE" opacity=".55"/><text x="320" y="250" font-size="150" text-anchor="middle">${emoji}</text><text x="320" y="400" font-family="sans-serif" font-weight="700" font-size="36" fill="#1F1D36" text-anchor="middle">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export class DemoStore {
  private state: DemoState;
  private readonly now: () => Date;
  private readonly objectUrl: (blob: Blob) => string;
  private readonly randomToken: () => string;
  private readonly sampleContent: boolean;
  private idCounter = 0;
  readonly bingo = new DemoBingo({
    memberName: (id) => this.state.members.find((m) => m.id === id)?.name,
    year: () => this.state.year,
    iso: () => this.iso(),
    objectUrl: (blob) => this.objectUrl(blob),
    nextId: (prefix) => this.nextId(prefix),
  });

  readonly feud = new DemoFeudBoards({
    memberName: (id) => this.state.members.find((m) => m.id === id)?.name,
    iso: () => this.iso(),
    nextId: (prefix) => this.nextId(prefix),
  });

  /** DER-79: Finish the Sentence starters (built-ins, the GM's own, player pitches). */
  readonly starters = new DemoSentenceStarters({
    memberName: (id) => this.state.members.find((m) => m.id === id)?.name,
    iso: () => this.iso(),
    nextId: (prefix) => this.nextId(prefix),
  });

  constructor(opts: DemoStoreOptions = {}) {
    this.now = opts.now ?? (() => new Date());
    this.objectUrl = opts.objectUrl ?? defaultObjectUrl;
    this.randomToken = opts.randomToken ?? defaultToken;
    this.sampleContent = opts.sampleContent ?? true;
    this.state = {
      eventTitle: "Rewind Rumble 2026",
      year: 2026,
      blindBoxMode: false,
      lanSubmitBaseUrl: opts.lanSubmitBaseUrl ?? "http://localhost:5173",
      tunnelSubmitBaseUrl: null,
      members: [],
      invites: [],
      media: [],
      prompts: [],
      chatStats: null,
      surveyQuestions: surveyPreset("unhinged"),
      surveyAnswers: [],
    };
    if (opts.seed ?? true) this.seedDemo(true);
  }

  // ---------- helpers ----------
  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}-${this.now().getTime().toString(36)}-${this.idCounter}`;
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private memberForToken(token: string): FamilyMember {
    const invite = this.state.invites.find((i) => i.token === token && !i.revoked);
    if (!invite) notFound();
    const member = this.state.members.find((m) => m.id === invite.memberId);
    if (!member) notFound();
    return member;
  }

  private touchInvite(memberId: string, submitted: boolean): void {
    const invite = this.state.invites.find((i) => i.memberId === memberId && !i.revoked);
    if (!invite) return;
    invite.submissionCount =
      this.state.media.filter((m) => m.memberId === memberId).length +
      this.state.prompts.filter((p) => p.memberId === memberId).length;
    if (submitted) invite.lastSubmittedAt = this.iso();
  }

  private makeInvite(member: FamilyMember, token: string): InviteRecord {
    const invite: InviteRecord = {
      memberId: member.id,
      memberName: member.name,
      token,
      createdAt: this.iso(),
      lastSubmittedAt: null,
      submissionCount: 0,
      revoked: false,
    };
    this.state.invites.push(invite);
    return invite;
  }

  private addSampleContent(): void {
    const byId = (id: string) => this.state.members.find((m) => m.id === id);
    const samples: Array<[string, string, string, string, string]> = [
      ["grandpa-hal", "Pops vs. the giant pumpkin", "🎃", "#FFD147", "Guess how much it weighed!"],
      ["aunt-maya", "Beach day chaos", "🏖️", "#3AA6FF", "Where was this taken?"],
      ["cousin-sam", "Sam's first car (RIP bumper)", "🚗", "#FF9A76", ""],
      ["mom-claire", "Thanksgiving pie disaster", "🥧", "#2CD18A", "What happens next?"],
    ];
    for (const [memberId, caption, emoji, bg, trivia] of samples) {
      const m = byId(memberId);
      if (!m) continue;
      this.state.media.push({
        id: this.nextId("media"),
        memberId: m.id,
        memberName: m.name,
        kind: "photo",
        mimeType: "image/svg+xml",
        sizeBytes: 48_000,
        mediaUrl: sampleSvg(caption, emoji, bg),
        caption,
        triviaPrompt: trivia || undefined,
        freezeAtSec: null,
        status: "pending",
        assignedAct: "unassigned",
        exifStripped: true,
        createdAt: this.iso(),
      });
    }
    const prompts: Array<[string, PromptCategory, string, string, string | null]> = [
      ["grandma-rose", "quote", "Funny Quote Someone Said", "\"I don't need GPS, I have instincts.\"", "grandpa-hal"],
      ["dad-dave", "award-nomination", "Nominate Someone for a Goofy Award", "Most Likely to Fall Asleep During a Movie", "grandpa-hal"],
      ["cousin-zoe", "inside-joke", "Inside Joke", "The Great Lasagna Incident", null],
    ];
    for (const [memberId, category, promptText, answerText, about] of prompts) {
      const m = byId(memberId);
      if (!m) continue;
      this.state.prompts.push({
        id: this.nextId("prompt"),
        memberId: m.id,
        memberName: m.name,
        category,
        promptText,
        answerText,
        aboutMemberId: about,
        status: "pending",
        assignedAct: "unassigned",
        createdAt: this.iso(),
      });
    }
    for (const m of this.state.members) this.touchInvite(m.id, this.state.media.some((x) => x.memberId === m.id));
    const answers: Array<[string, string, Partial<SurveyAnswer>]> = [
      ["grandpa-hal", "unhinged-01", { selectedChoice: 0, note: "I've eaten worse at the VFW." }],
      ["aunt-maya", "unhinged-03", { customAnswer: "Hand him a slice of pie and ask about his mother" }],
      ["dad-dave", "unhinged-07", { targetMemberId: "grandpa-hal", note: "The leaf blower standoff of 2026." }],
    ];
    for (const [memberId, questionId, fields] of answers) {
      const m = byId(memberId);
      if (!m || !this.state.surveyQuestions.some((q) => q.id === questionId)) continue;
      this.state.surveyAnswers.push({
        questionId,
        memberId: m.id,
        memberName: m.name,
        selectedChoice: null,
        customAnswer: null,
        targetMemberId: null,
        note: null,
        updatedAt: this.iso(),
        ...fields,
      });
    }
  }

  private isMember = (id: string) => this.state.members.some((m) => m.id === id);

  private surveyRule<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof SurveyRuleError) throw new ApiError(400, e.code, e.message);
      throw e;
    }
  }

  // ---------- submit (token-scoped) ----------
  getSession(token: string): SubmitSessionResponse {
    const member = this.memberForToken(token);
    return structuredClone({
      eventTitle: this.state.eventTitle,
      year: this.state.year,
      member,
      myMedia: this.state.media.filter((m) => m.memberId === member.id),
      myPrompts: this.state.prompts.filter((p) => p.memberId === member.id),
      familyChoices: this.state.members.map((m) => ({ id: m.id, name: m.name })),
      importedHotSeatRounds: 0,
      surveyQuestions: this.state.surveyQuestions,
      mySurveyAnswers: this.state.surveyAnswers.filter((a) => a.memberId === member.id),
      myFeudBoards: this.feud.mine(member.id),
      mySentenceStarters: this.starters.mine(member.id),
      limits: { ...DEMO_LIMITS },
    });
  }

  updateAvatar(token: string, req: UpdateAvatarRequest): FamilyMember {
    const member = this.memberForToken(token);
    if (!isColor(req.bodyColor) || !isHat(req.hat)) throw new ApiError(400, "invalid_avatar", "Invalid avatar");
    if (req.nickname !== undefined) {
      const nickname = parseNickname(req.nickname);
      if (nickname === null) throw new ApiError(400, "invalid_name", "Use up to 30 characters without control characters.");
      member.nickname = nickname || undefined;
    }
    member.avatar = {
      ...member.avatar,
      bodyColor: req.bodyColor,
      hat: req.hat,
      cropCenter: req.cropCenter ?? member.avatar.cropCenter,
      skinTone: req.skinTone ?? member.avatar.skinTone,
      hairStyle: req.hairStyle ?? member.avatar.hairStyle,
      hairColor: req.hairColor ?? member.avatar.hairColor,
    };
    return structuredClone(member);
  }

  uploadSelfie(token: string, file: Blob): FamilyMember {
    const member = this.memberForToken(token);
    if (!guessMime(file).startsWith("image/")) throw new ApiError(415, "unsupported_media", "Selfie must be a photo.");
    if (file.size > MAX_SELFIE_BYTES) throw new ApiError(413, "too_large", "Selfie is too large.");
    member.avatar = { ...member.avatar, selfieUrl: this.objectUrl(file) };
    return structuredClone(member);
  }

  uploadMedia(token: string, input: UploadMediaInput): SubmissionItem {
    const member = this.memberForToken(token);
    const mimeType = guessMime(input.file, input.fileName);
    if (!ALLOWED_MEDIA.test(mimeType)) {
      throw new ApiError(415, "unsupported_media", "That file type isn't supported. Try a photo or video.");
    }
    const kind = mimeType.startsWith("video/") ? "video" : "photo";
    const limit = kind === "video" ? DEMO_LIMITS.maxVideoBytes : DEMO_LIMITS.maxPhotoBytes;
    if (input.file.size > limit) throw new ApiError(413, "too_large", "That file is too big.");
    const mine = this.state.media.filter((m) => m.memberId === member.id).length;
    if (mine >= DEMO_LIMITS.maxItemsPerMember) throw new ApiError(429, "quota_exceeded", "Upload limit reached.");
    const item: SubmissionItem = {
      id: this.nextId("media"),
      memberId: member.id,
      memberName: member.name,
      kind,
      mimeType,
      sizeBytes: input.file.size,
      mediaUrl: this.objectUrl(input.file),
      happenedAt: input.happenedAt?.trim() || undefined,
      caption: input.caption?.trim() ?? "",
      triviaPrompt: input.triviaPrompt?.trim() || undefined,
      freezeAtSec: null,
      status: "pending",
      assignedAct: "unassigned",
      exifStripped: kind === "photo",
      createdAt: this.iso(),
    };
    this.state.media.push(item);
    this.touchInvite(member.id, true);
    return structuredClone(item);
  }

  deleteOwnMedia(token: string, itemId: string): void {
    const member = this.memberForToken(token);
    const idx = this.state.media.findIndex((m) => m.id === itemId && m.memberId === member.id);
    if (idx < 0) notFound();
    this.state.media.splice(idx, 1);
    this.touchInvite(member.id, false);
  }

  createPrompt(token: string, req: CreatePromptRequest): PromptSubmission {
    const member = this.memberForToken(token);
    const answer = req.answerText?.trim() ?? "";
    if (!answer) throw new ApiError(400, "empty_answer", "Please type an answer first.");
    if (req.aboutMemberId && !this.state.members.some((m) => m.id === req.aboutMemberId)) {
      throw new ApiError(400, "unknown_member", "Unknown family member.");
    }
    const prompt: PromptSubmission = {
      id: this.nextId("prompt"),
      memberId: member.id,
      memberName: member.name,
      category: req.category,
      promptText: req.promptText,
      answerText: answer,
      aboutMemberId: req.aboutMemberId ?? null,
      status: "pending",
      assignedAct: "unassigned",
      createdAt: this.iso(),
    };
    this.state.prompts.push(prompt);
    this.touchInvite(member.id, true);
    return structuredClone(prompt);
  }

  /** DER-76: this token's member id, for its own Family Feud pitches. */
  memberIdForToken(token: string): string {
    return this.memberForToken(token).id;
  }

  deleteOwnPrompt(token: string, promptId: string): void {
    const member = this.memberForToken(token);
    const idx = this.state.prompts.findIndex((p) => p.id === promptId && p.memberId === member.id);
    if (idx < 0) notFound();
    this.state.prompts.splice(idx, 1);
    this.touchInvite(member.id, false);
  }

  upsertSurveyAnswer(token: string, questionId: string, req: UpsertSurveyAnswerRequest): SurveyAnswer {
    const member = this.memberForToken(token);
    const fields = this.surveyRule(() => normalizeAnswer(req));
    const q = this.state.surveyQuestions.find((x) => x.id === questionId);
    if (!q) notFound();
    const problem = answerProblem(q, fields, this.isMember);
    if (problem) throw new ApiError(400, "invalid_answer", problem);
    const answer: SurveyAnswer = { questionId, memberId: member.id, memberName: member.name, ...fields, updatedAt: this.iso() };
    const idx = this.state.surveyAnswers.findIndex((a) => a.questionId === questionId && a.memberId === member.id);
    if (idx >= 0) this.state.surveyAnswers[idx] = answer;
    else this.state.surveyAnswers.push(answer);
    return structuredClone(answer);
  }

  deleteOwnSurveyAnswer(token: string, questionId: string): void {
    const member = this.memberForToken(token);
    const idx = this.state.surveyAnswers.findIndex((a) => a.questionId === questionId && a.memberId === member.id);
    if (idx < 0) notFound();
    this.state.surveyAnswers.splice(idx, 1);
  }

  // ---------- GM ----------
  getOverview(): GmStudioOverview {
    return structuredClone({ ...this.state, liveQuickTunnelUrl: null });
  }

  updateSettings(req: GmSettingsRequest): GmStudioOverview {
    if (req.eventTitle !== undefined) this.state.eventTitle = req.eventTitle;
    if (req.year !== undefined) this.state.year = req.year;
    if (req.blindBoxMode !== undefined) this.state.blindBoxMode = req.blindBoxMode;
    if (req.tunnelSubmitBaseUrl !== undefined) {
      const v = req.tunnelSubmitBaseUrl?.trim();
      this.state.tunnelSubmitBaseUrl = v ? v : null;
    }
    return this.getOverview();
  }

  createMember(req: CreateMemberRequest): { member: FamilyMember; invite: InviteRecord } {
    const name = req.name?.trim();
    if (!name) throw new ApiError(400, "empty_name", "Name is required.");
    let id = slugify(name);
    for (let n = 2; this.state.members.some((m) => m.id === id); n++) id = `${slugify(name)}-${n}`;
    const member: FamilyMember = {
      id,
      name,
      nickname: req.nickname?.trim() || undefined,
      avatar: {
        bodyColor: COLOR_CYCLE[this.state.members.length % COLOR_CYCLE.length],
        hat: "none",
        selfieUrl: null,
      },
      createdAt: this.iso(),
    };
    this.state.members.push(member);
    const invite = this.makeInvite(member, this.randomToken());
    return structuredClone({ member, invite });
  }

  rotateToken(memberId: string): InviteRecord {
    const member = this.state.members.find((m) => m.id === memberId);
    if (!member) notFound();
    const old = this.state.invites.filter((i) => i.memberId === memberId && !i.revoked);
    for (const i of old) i.revoked = true;
    const invite = this.makeInvite(member, this.randomToken());
    invite.submissionCount = old[0]?.submissionCount ?? 0;
    invite.lastSubmittedAt = old[0]?.lastSubmittedAt ?? null;
    // Keep only the live invite per member in the overview (revoked tokens are forgotten).
    this.state.invites = this.state.invites.filter((i) => !i.revoked);
    return structuredClone(invite);
  }

  deleteMember(memberId: string): void {
    if (!this.state.members.some((m) => m.id === memberId)) notFound();
    this.state.members = this.state.members.filter((m) => m.id !== memberId);
    this.state.invites = this.state.invites.filter((i) => i.memberId !== memberId);
    this.state.media = this.state.media.filter((m) => m.memberId !== memberId);
    this.state.prompts = this.state.prompts.filter((p) => p.memberId !== memberId);
    this.bingo.forgetMember(memberId);
    this.feud.forgetMember(memberId);
    this.starters.forgetMember(memberId);
    this.state.surveyAnswers = pruneAnswers(
      this.state.surveyAnswers.filter((a) => a.memberId !== memberId),
      this.state.surveyQuestions,
      this.isMember,
    );
  }

  saveSurveyQuestions(req: SaveSurveyQuestionsRequest): GmStudioOverview {
    const questions = this.surveyRule(() => validateQuestions(req.questions, () => this.nextId("q")));
    this.replaceSurveyDeck(questions);
    return this.getOverview();
  }

  loadSurveyPreset(preset: SurveyPresetId): GmStudioOverview {
    if (preset !== "unhinged" && preset !== "clean") throw new ApiError(400, "invalid_body", "Unknown preset");
    this.replaceSurveyDeck(surveyPreset(preset));
    return this.getOverview();
  }

  private replaceSurveyDeck(questions: SurveyQuestion[]): void {
    this.state.surveyQuestions = questions;
    this.state.surveyAnswers = pruneAnswers(this.state.surveyAnswers, questions, this.isMember);
  }

  moderateMedia(itemId: string, req: ModerateItemRequest): SubmissionItem {
    const item = this.state.media.find((m) => m.id === itemId);
    if (!item) notFound();
    if (req.status !== undefined) item.status = req.status;
    if (req.assignedAct !== undefined) item.assignedAct = req.assignedAct;
    if (req.happenedAt !== undefined) item.happenedAt = req.happenedAt?.trim() || undefined;
    if (req.caption !== undefined) item.caption = req.caption;
    if (req.triviaPrompt !== undefined) item.triviaPrompt = req.triviaPrompt || undefined;
    if (req.freezeAtSec !== undefined) item.freezeAtSec = req.freezeAtSec;
    return structuredClone(item);
  }

  deleteMedia(itemId: string): void {
    const item = this.state.media.find((m) => m.id === itemId);
    if (!item) notFound();
    this.state.media = this.state.media.filter((m) => m.id !== itemId);
    this.touchInvite(item.memberId, false);
  }

  moderatePrompt(promptId: string, req: ModerateItemRequest): PromptSubmission {
    const p = this.state.prompts.find((x) => x.id === promptId);
    if (!p) notFound();
    const prompt = req.promptText?.trim();
    const answer = req.answerText?.trim();
    const about = req.aboutMemberId?.trim() || null;
    const name = req.aboutName?.replace(/\p{Cc}/gu, " ").trim() || null;
    if (name && (about || [...name].length > 80)) {
      throw new ApiError(400, "bad_request", "Use one roster member or a name of at most 80 characters.");
    }
    if ((prompt !== undefined && (!prompt || [...prompt].length > 280)) ||
        (answer !== undefined && (!answer || [...answer].length > 1000)) ||
        (about && !this.state.members.some((m) => m.id === about))) {
      throw new ApiError(400, "bad_request", "Check prompt, answer and roster member.");
    }
    if (prompt !== undefined) p.promptText = prompt;
    if (answer !== undefined) p.answerText = answer;
    if (req.aboutMemberId !== undefined || name) p.aboutMemberId = about;
    if (req.aboutName !== undefined || about) p.aboutName = name;
    if (req.status !== undefined) p.status = req.status;
    if (req.assignedAct !== undefined) p.assignedAct = req.assignedAct as AssignedAct;
    return structuredClone(p);
  }

  deletePrompt(promptId: string): void {
    const p = this.state.prompts.find((x) => x.id === promptId);
    if (!p) notFound();
    this.state.prompts = this.state.prompts.filter((x) => x.id !== promptId);
    this.touchInvite(p.memberId, false);
  }

  parseChatText(text: string, format: ParseChatInput["format"], year: number | null): ChatStatsSummary {
    const summary = summarizeChat(text, format, year);
    this.state.chatStats = summary;
    return structuredClone(summary);
  }

  /** Mirrors `POST /api/gm/seed-demo`: never overwrites a non-empty roster unless forced. */
  seedDemo(force = false): void {
    if (this.state.members.length > 0 && !force) return;
    this.state.eventTitle = demoFamily.eventTitle;
    this.state.year = demoFamily.year;
    this.state.members = [];
    this.state.invites = [];
    this.state.media = [];
    this.state.prompts = [];
    this.state.surveyAnswers = [];
    this.state.chatStats = null;
    for (const m of demoFamily.members) {
      const member: FamilyMember = {
        id: m.id,
        name: m.name,
        nickname: "nickname" in m ? m.nickname : undefined,
        avatar: {
          bodyColor: isColor(m.bodyColor) ? m.bodyColor : "coral",
          hat: isHat(m.hat) ? m.hat : "none",
          selfieUrl: null,
        },
        createdAt: this.iso(),
      };
      this.state.members.push(member);
      // Deterministic tokens so the landing hub can deep-link straight into a demo portal.
      this.makeInvite(member, `demo-${m.id}`);
    }
    this.bingo.seed();
    // A fresh boot or forced reset reseeds the demo Feud boards (Zoe's pitch) for this roster.
    this.feud.seed();
    this.starters.seed();
    if (this.sampleContent) this.addSampleContent();
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Wraps a DemoStore in the async `ApiClient` interface. */
export function createDemoClient(store: DemoStore): ApiClient {
  const run = async <T>(fn: () => T): Promise<T> => {
    await tick();
    return fn();
  };
  return {
    kind: "demo",
    health: () => run(() => ({ status: "ok" as const, mode: "gm" as const, version: "0.1.0-demo" })),
    submit: {
      getSession: (token) => run(() => store.getSession(token)),
      updateAvatar: (token, req) => run(() => store.updateAvatar(token, req)),
      uploadSelfie: (token, file) => run(() => store.uploadSelfie(token, file)),
      uploadMedia: async (token, input, onProgress) => {
        for (const f of [0.15, 0.45, 0.8]) {
          onProgress?.(f);
          await new Promise((r) => setTimeout(r, 90));
        }
        const item = store.uploadMedia(token, input);
        onProgress?.(1);
        return item;
      },
      deleteMedia: (token, itemId) => run(() => store.deleteOwnMedia(token, itemId)),
      createPrompt: (token, req) => run(() => store.createPrompt(token, req)),
      deletePrompt: (token, promptId) => run(() => store.deleteOwnPrompt(token, promptId)),
      upsertSurveyAnswer: (token, questionId, req) => run(() => store.upsertSurveyAnswer(token, questionId, req)),
      deleteSurveyAnswer: (token, questionId) => run(() => store.deleteOwnSurveyAnswer(token, questionId)),
      pitchFeudBoard: (token, req) => run(() => store.feud.pitch(store.memberIdForToken(token), req)),
      updateFeudPitch: (token, id, req) => run(() => store.feud.updatePitch(store.memberIdForToken(token), id, req)),
      deleteFeudPitch: (token, id) => run(() => store.feud.deletePitch(store.memberIdForToken(token), id)),
      pitchSentenceStarter: (token, req) => run(() => store.starters.pitch(store.memberIdForToken(token), req)),
      updateSentenceStarter: (token, id, req) => run(() => store.starters.updatePitch(store.memberIdForToken(token), id, req)),
      deleteSentenceStarter: (token, id) => run(() => store.starters.deletePitch(store.memberIdForToken(token), id)),
      selfieUrl: (_token, member) => member.avatar.selfieUrl,
      mediaFileUrl: (_token, item) => item.mediaUrl,
    },
    gm: {
      getOverview: () => run(() => store.getOverview()),
      updateSettings: (req) => run(() => store.updateSettings(req)),
      createMember: (req) => run(() => store.createMember(req)),
      rotateToken: (memberId) => run(() => store.rotateToken(memberId)),
      deleteMember: (memberId) => run(() => store.deleteMember(memberId)),
      moderateMedia: (id, req) => run(() => store.moderateMedia(id, req)),
      deleteMedia: (id) => run(() => store.deleteMedia(id)),
      moderatePrompt: (id, req) => run(() => store.moderatePrompt(id, req)),
      deletePrompt: (id) => run(() => store.deletePrompt(id)),
      parseChatStats: async (input) => {
        const text = await input.file.text();
        return store.parseChatText(text, input.format, input.year ?? null);
      },
      seedDemo: (opts) => run(() => store.seedDemo(opts?.force ?? false)),
      saveSurveyQuestions: (req) => run(() => store.saveSurveyQuestions(req)),
      loadSurveyPreset: (preset) => run(() => store.loadSurveyPreset(preset)),
      listFeudBoards: () => run(() => store.feud.list()),
      createFeudBoard: (req) => run(() => store.feud.create(req)),
      appendFeudBoardAnswer: (id, req) => run(() => {
        const board = store.feud.list().boards.find((b) => b.id === id);
        if (!board) throw new ApiError(404, "not_found", "Not found");
        if (Object.keys(req).some((k) => k !== "label" && k !== "points") || typeof req.label !== "string") {
          throw new ApiError(400, "invalid_body", "Expected an answer and points.");
        }
        const label = req.label.replace(/[\p{Cc}\s]+/gu, " ").trim();
        if (!label || Array.from(label).length > MAX_FEUD_ANSWER_CHARS || board.answers.some((a) => a.label.toLowerCase() === label.toLowerCase())) {
          throw new ApiError(400, "invalid_feud_board", "Enter a unique answer of 1 to 60 characters.");
        }
        if (board.answers.length >= FEUD_BOARD_MAX_ANSWERS) throw new ApiError(400, "board_full", "This board is full. Choose another board.");
        const slack = board.answers.reduce((sum, a) => sum + Math.max(0, a.points - 1), 0);
        if (!Number.isInteger(req.points) || req.points < 1 || req.points > slack) {
          throw new ApiError(400, "insufficient_points", "Choose 1 to " + slack + " points for the new answer.");
        }
        return store.feud.update(id, { answers: previewFeudAnswer(board.answers, { label, points: req.points }) });
      }),
      updateFeudBoard: (id, req) => run(() => store.feud.update(id, req)),
      deleteFeudBoard: (id) => run(() => store.feud.remove(id)),
      setFeudBuiltins: (include) => run(() => store.feud.setIncludeBuiltins(include)),
      listSentenceStarters: () => run(() => store.starters.list()),
      createSentenceStarter: (req) => run(() => store.starters.create(req)),
      updateSentenceStarter: (id, req) => run(() => store.starters.update(id, req)),
      deleteSentenceStarter: (id) => run(() => store.starters.remove(id)),
      setSentenceStarterBuiltins: (include) => run(() => store.starters.setIncludeBuiltins(include)),
      getBingo: () => run(() => store.bingo.board()),
      saveBingoCard: (memberId, req) => run(() => store.bingo.save(memberId, req)),
      deleteBingoCard: (memberId) => run(() => store.bingo.remove(memberId)),
      uploadBingoProof: (input) => run(() => store.bingo.uploadProof(input)),
      bingoMediaUrl: (mediaId) => store.bingo.mediaUrl(mediaId),
      mediaFileUrl: (item) => item.mediaUrl,
      memberSelfieUrl: (member) => member.avatar.selfieUrl,
    },
  };
}

let singleton: { store: DemoStore; client: ApiClient } | null = null;

/** One shared demo backend per browser tab, so GM Studio and /submit see the same data. */
export function getDemoClient(): ApiClient {
  if (!singleton) {
    const origin = typeof window !== "undefined" ? window.location.origin : undefined;
    const store = new DemoStore({ lanSubmitBaseUrl: origin });
    singleton = { store, client: createDemoClient(store) };
  }
  return singleton.client;
}
