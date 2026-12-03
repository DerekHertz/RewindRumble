/**
 * Shared TypeScript contracts for Rewind Rumble (Phase 1: Pre-Submission, GM Studio, Chat Stats).
 * Rust backend (`crates/server` & `crates/chat-parser`) MUST serialize/deserialize matching camelCase JSON.
 */

export type ToyHatId =
  | "none"
  | "crown"
  | "beanie"
  | "chef"
  | "cone"
  | "sunglasses"
  | "party"
  | "cat-ears";

export type ToyColorId =
  | "coral"
  | "sunbeam"
  | "mint"
  | "sky"
  | "lavender"
  | "peach"
  | "berry"
  | "tangerine";

/** Paper-Mario chibi skin tones (`kit3d`). */
export type ChibiSkinId = "porcelain" | "peach" | "honey" | "caramel" | "cocoa" | "umber";

/** Paper-Mario chibi hair styles (`kit3d`). */
export type ChibiHairStyleId = "tuft" | "bob" | "bun" | "curly" | "spiky" | "bald";

/** Paper-Mario chibi hair colours (`kit3d`). */
export type ChibiHairColorId = "ink" | "chestnut" | "auburn" | "blonde" | "silver" | "bubblegum";

export interface AvatarConfig {
  /** Shirt colour of the chibi (historically the toy body colour). */
  bodyColor: ToyColorId;
  hat: ToyHatId;
  /** Relative URL served ONLY on localhost/LAN or scoped to the owning invite token */
  selfieUrl: string | null;
  /** Optional crop focal point (0..1) */
  cropCenter?: { x: number; y: number; zoom: number };
  /** Optional chibi look; omitted on older saves, where clients derive a stable default from the member id. */
  skinTone?: ChibiSkinId;
  hairStyle?: ChibiHairStyleId;
  hairColor?: ChibiHairColorId;
}

export interface FamilyMember {
  id: string;
  name: string;
  nickname?: string;
  avatar: AvatarConfig;
  createdAt: string;
}

export interface InviteRecord {
  memberId: string;
  memberName: string;
  /** 256-bit cryptographically random URL-safe token */
  token: string;
  createdAt: string;
  lastSubmittedAt: string | null;
  submissionCount: number;
  revoked: boolean;
}

export type MediaKind = "photo" | "video";

export type SubmissionStatus = "pending" | "approved" | "rejected";

export type AssignedAct = "unassigned" | "receipts" | "freeze-frame" | "switchboard" | "awards";

export interface SubmissionItem {
  id: string;
  memberId: string;
  memberName: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  /** Relative preview URL (scoped by token on /submit, or localhost-only on /gm) */
  mediaUrl: string;
  caption: string;
  /** Optional "Where was this?" / "What happens next?" trivia prompt from submitter */
  triviaPrompt?: string;
  /** Optional pause timestamp in seconds for Freeze Frame videos */
  freezeAtSec?: number | null;
  status: SubmissionStatus;
  assignedAct: AssignedAct;
  exifStripped: boolean;
  createdAt: string;
}

export type PromptCategory = "quote" | "brag-or-disaster" | "award-nomination" | "inside-joke";

export interface PromptSubmission {
  id: string;
  memberId: string;
  memberName: string;
  category: PromptCategory;
  promptText: string;
  answerText: string;
  /** Optional family member targeted by quote or award nomination */
  aboutMemberId?: string | null;
  status: SubmissionStatus;
  assignedAct: AssignedAct;
  createdAt: string;
}

/** Response returned to a player opening /submit?invite=<token> (strictly scoped to THAT player!) */
export interface SubmitSessionResponse {
  eventTitle: string;
  year: number;
  member: FamilyMember;
  /** Strictly ONLY this player's own media submissions (blind drop!) */
  myMedia: SubmissionItem[];
  /** Strictly ONLY this player's own prompt answers */
  myPrompts: PromptSubmission[];
  /** Lightweight roster of member names/IDs ONLY for "who said this / nominate" dropdowns (never exposes others' submissions) */
  familyChoices: Array<{ id: string; name: string }>;
  /** The GM's current Unhinged Survey deck, in order */
  surveyQuestions: SurveyQuestion[];
  /** Strictly ONLY this player's own survey answers (blind drop!) */
  mySurveyAnswers: SurveyAnswer[];
  limits: {
    maxPhotoBytes: number;
    maxVideoBytes: number;
    maxItemsPerMember: number;
  };
}

export type SurveyQuestionKind = "wyr" | "scenario" | "most-likely";

/** Built-in starter decks GM Studio can load (`POST /api/gm/survey/preset`). */
export type SurveyPresetId = "unhinged" | "clean";

/**
 * One Unhinged Survey card.
 * - `wyr` (Would You Rather): exactly 2 `choices`; `allowCustomAnswer` is always false.
 * - `scenario`: 2–6 preset `choices`; `allowCustomAnswer: true` adds a "Write my own!" answer.
 * - `most-likely` (Most Likely To / family roast): `choices` is empty — players tap a face from `familyChoices`.
 */
export interface SurveyQuestion {
  /** `[A-Za-z0-9_-]{1,64}`; preset questions use stable ids like `unhinged-03` */
  id: string;
  kind: SurveyQuestionKind;
  /** 1–280 characters */
  prompt: string;
  /** Each 1–140 characters */
  choices: string[];
  allowCustomAnswer: boolean;
}

/**
 * One player's answer to one survey question (at most one per player per question).
 * Exactly one of `selectedChoice` / `customAnswer` / `targetMemberId` is set, matching the question kind:
 * `wyr` → `selectedChoice`; `scenario` → `selectedChoice` OR `customAnswer` (only when allowed); `most-likely` → `targetMemberId`.
 */
export interface SurveyAnswer {
  questionId: string;
  memberId: string;
  memberName: string;
  /** Index into `SurveyQuestion.choices` */
  selectedChoice: number | null;
  /** Player-written answer (1–280 characters) for `scenario` questions with `allowCustomAnswer` */
  customAnswer: string | null;
  /** Family member picked on a `most-likely` question */
  targetMemberId: string | null;
  /** Optional one-line defense / roast (≤ 280 characters) */
  note: string | null;
  updatedAt: string;
}

/** Body of `PUT /api/submit/:token/survey/:questionId` (replaces this player's answer). */
export interface UpsertSurveyAnswerRequest {
  selectedChoice?: number | null;
  customAnswer?: string | null;
  targetMemberId?: string | null;
  note?: string | null;
}

/** A question as sent by GM Studio: omit `id` for a brand-new question (the server assigns one). */
export type SurveyQuestionInput = Omit<SurveyQuestion, "id"> & { id?: string };

/** Body of `PUT /api/gm/survey/questions` — the full, ordered question list. */
export interface SaveSurveyQuestionsRequest {
  questions: SurveyQuestionInput[];
}

/** Body of `POST /api/gm/survey/preset`. */
export interface LoadSurveyPresetRequest {
  preset: SurveyPresetId;
}

export interface UpdateAvatarRequest {
  bodyColor: ToyColorId;
  hat: ToyHatId;
  cropCenter?: { x: number; y: number; zoom: number };
  /** Omitted fields keep whatever the member saved before. */
  skinTone?: ChibiSkinId;
  hairStyle?: ChibiHairStyleId;
  hairColor?: ChibiHairColorId;
}

export interface CreatePromptRequest {
  category: PromptCategory;
  promptText: string;
  answerText: string;
  aboutMemberId?: string | null;
}

export interface ChatParticipantStat {
  name: string;
  messageCount: number;
  mediaCount: number;
  wordCount: number;
  topEmojis: Array<{ emoji: string; count: number }>;
  nightOwlMessages: number; // 00:00 - 04:59 local
  longestStreakDays: number;
}

export interface ChatStatsSummary {
  sourceFormat: "whatsapp" | "imessage-csv" | "discord-json" | "generic-csv";
  parsedAt: string;
  yearFilter: number | null;
  totalMessages: number;
  totalWords: number;
  totalMediaMentions: number;
  busiestDay: { date: string; count: number } | null;
  topEmojis: Array<{ emoji: string; count: number }>;
  participants: ChatParticipantStat[];
  /** Suggested Over/Under trivia questions computed deterministically from pure counts */
  suggestedOverUnder: Array<{
    id: string;
    question: string;
    answer: number;
    unit: string;
  }>;
}

export interface GmStudioOverview {
  eventTitle: string;
  year: number;
  blindBoxMode: boolean;
  /** Base URL for LAN submission links and optional active tunnel URL */
  lanSubmitBaseUrl: string;
  tunnelSubmitBaseUrl: string | null;
  members: FamilyMember[];
  invites: InviteRecord[];
  media: SubmissionItem[];
  prompts: PromptSubmission[];
  chatStats: ChatStatsSummary | null;
  surveyQuestions: SurveyQuestion[];
  /** Every player's survey answers (GM port only) */
  surveyAnswers: SurveyAnswer[];
}

export interface CreateMemberRequest {
  name: string;
  nickname?: string;
}

export interface ModerateItemRequest {
  status?: SubmissionStatus;
  assignedAct?: AssignedAct;
  caption?: string;
  triviaPrompt?: string;
  freezeAtSec?: number | null;
}

// ---------------------------------------------------------------------------
// D-27: spice setting & Google Forms CSV importer (GM listener only, port 3001)
// ---------------------------------------------------------------------------

/** Show tone: Grandma-safe `cozy` or Family Feud `unhinged` (the local default; demo packs play `cozy`). */
export type SpiceLevel = "cozy" | "unhinged";

/** Body of `PUT /api/gm/spice` and the response of `GET`/`PUT /api/gm/spice`. */
export interface SpiceSetting {
  spice: SpiceLevel;
}

/** Body of `POST /api/gm/forms-csv/preview` (UTF-8 CSV, at most 2 MiB; 400 `invalid_csv`, 413 `too_large`). */
export interface FormsCsvPreviewRequest {
  csv: string;
}

/** `contact` (email/phone) columns are ignored and their cells never echoed. */
export type FormsColumnKind = "timestamp" | "contact" | "name" | "most_likely" | "free_text" | "ignored";

export interface FormsColumnPreview {
  index: number;
  header: string;
  kind: FormsColumnKind;
}

/** One responder (duplicate submissions merged; the latest non-empty answer wins). */
export interface FormsRespondentPreview {
  rawName: string;
  /** Absent when nobody (or more than one member) matched: pick by hand. */
  matchedMemberId?: string;
  /** 0 (no match) … 1 (exact name or nickname). */
  confidence: number;
  submissions: number;
}

export interface MostLikelyVote {
  voterMemberId: string;
  targetMemberId: string;
}

export interface FormsMostLikelyCandidate {
  id: string;
  prompt: string;
  /** Every roster pick, most votes first (multi-name answers count each name). */
  tally: Array<{ memberId: string; name: string; count: number }>;
  /** One importable vote per matched respondent (their first matched pick). */
  votes: MostLikelyVote[];
  /** Picks that matched nobody on the roster. */
  unmatched: string[];
}

export interface SurveySaysAnswer {
  label: string;
  count: number;
}

export interface FormsSurveySaysCandidate {
  id: string;
  prompt: string;
  respondents: number;
  /** Most respondents first; `variants` are the spellings folded together. */
  answers: Array<SurveySaysAnswer & { variants: string[] }>;
}

export interface FormsWhoWroteThatCandidate {
  id: string;
  prompt: string;
  quote: string;
  authorMemberId: string;
  authorName: string;
  /** Up to 3 roster members, never the author. */
  decoyMemberIds: string[];
}

/** Response of `POST /api/gm/forms-csv/preview` (nothing is written). */
export interface FormsCsvPreview {
  columns: FormsColumnPreview[];
  respondents: FormsRespondentPreview[];
  mostLikely: FormsMostLikelyCandidate[];
  surveySays: FormsSurveySaysCandidate[];
  whoWroteThat: FormsWhoWroteThatCandidate[];
  warnings: string[];
}

/**
 * Body of `POST /api/gm/forms-csv/import`: only the GM-approved (and edited)
 * items. Preview candidates can be sent back as-is (extra fields are ignored).
 * Replaces the whole Family Feud bank (`feud-rounds.json`); "Most likely to…"
 * questions are upserted into the survey deck by prompt, votes become answers.
 */
export interface FormsCsvImportRequest {
  mostLikely?: Array<{ prompt: string; votes?: MostLikelyVote[] }>;
  /** 2–8 answers each; `respondents` ≥ the top count. */
  surveySays?: Array<{ prompt: string; respondents: number; answers: SurveySaysAnswer[] }>;
  whoWroteThat?: Array<{ prompt: string; quote: string; authorMemberId: string; decoyMemberIds?: string[] }>;
}

export interface FormsCsvImportResponse {
  mostLikely: number;
  mostLikelyVotes: number;
  surveySays: number;
  whoWroteThat: number;
}

export interface ApiErrorResponse {
  error: string;
  code: string;
}

export * from "./lobby";
export * from "./show";
export * from "./bingo";
