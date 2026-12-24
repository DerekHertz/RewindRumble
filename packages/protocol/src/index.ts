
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
export type ChibiSkinId = "porcelain" | "peach" | "honey" | "caramel" | "cocoa" | "umber"
  | "ivory" | "sand" | "golden" | "olive" | "sienna" | "espresso";

/** Paper-Mario chibi hair styles (`kit3d`). */
export type ChibiHairStyleId = "tuft" | "bob" | "bun" | "curly" | "spiky" | "bald"
  | "afro" | "space-buns" | "braids" | "mullet" | "pompadour" | "mohawk" | "beehive" | "combover" | "drama-bob" | "bowl";

/** Paper-Mario chibi hair colours (`kit3d`). */
export type ChibiHairColorId = "ink" | "chestnut" | "auburn" | "blonde" | "silver" | "bubblegum"
  | "cherry" | "cobalt" | "emerald" | "lavender";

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

export type AssignedAct = "unassigned" | "receipts" | "freeze-frame" | "hot-seat" | "jeopardy" | "scrapbook";

export interface SubmissionItem {
  id: string;
  memberId: string;
  memberName: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  /** Relative preview URL (scoped by token on /submit, or localhost-only on /gm) */
  mediaUrl: string;
  happenedAt?: string | null;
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
  aboutName?: string | null;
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
  spice?: SpiceLevel;
  /** DER-76: strictly ONLY this player's own Family Feud pitches. */
  myFeudBoards?: FeudBoard[];
  /** DER-79: strictly ONLY this player's own Finish the Sentence starters. */
  mySentenceStarters?: SentenceStarter[];
  limits: {
    maxPhotoBytes: number;
    maxVideoBytes: number;
    maxItemsPerMember: number;
  };
}

export type SurveyQuestionKind = "wyr" | "scenario" | "most-likely" | "open";

/** Built-in starter decks GM Studio can load (`POST /api/gm/survey/preset`). */
export type SurveyPresetId = "unhinged" | "clean";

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
  /**
   * Most answers to the current deck the GM agreed to drop. If more exist when the server swaps
   * (a player answered meanwhile), it refuses with 409 {@link SurveyPresetConflict} and changes
   * nothing. Omit for an unguarded load.
   */
  expectAnswerCount?: number;
}

/** 409 body of a guarded `POST /api/gm/survey/preset`: more answers exist than the GM confirmed. */
export interface SurveyPresetConflict {
  error: string;
  code: "answers_exist";
  /** Live answers to the current deck (what the GM must confirm dropping). */
  answerCount: number;
}

/** Match Rust str::trim, char::is_control and chars().count(). */
export function parseNickname(raw: string): string | null {
  const name = raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  return [...name].length > 30 || /\p{Cc}/u.test(name) ? null : name;
}

export interface UpdateAvatarRequest {
  /** Omit to keep the current nickname, send an empty string to clear it. */
  nickname?: string;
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
  /** DER-71: the supervised Quick Tunnel's live `https://<name>.trycloudflare.com` URL, else null. */
  liveQuickTunnelUrl: string | null;
  members: FamilyMember[];
  invites: InviteRecord[];
  media: SubmissionItem[];
  prompts: PromptSubmission[];
  chatStats: ChatStatsSummary | null;
  /** Playable Who Wrote That and Survey Says rounds imported into Hot Seat. */
  importedHotSeatRounds?: number;
  playableSurveySays?: number;
  surveyQuestions: SurveyQuestion[];
  /** Every player's survey answers (GM port only) */
  surveyAnswers: SurveyAnswer[];
}

export interface CreateMemberRequest {
  name: string;
  nickname?: string;
}

export interface ModerateItemRequest {
  promptText?: string;
  answerText?: string;
  aboutMemberId?: string | null;
  aboutName?: string | null;
  status?: SubmissionStatus;
  assignedAct?: AssignedAct;
  happenedAt?: string | null;
  caption?: string;
  triviaPrompt?: string;
  freezeAtSec?: number | null;
}

// ---------------------------------------------------------------------------
// D-27: spice setting & Google Forms CSV importer (GM listener only, port 3001)
// ---------------------------------------------------------------------------

/** Show tone: Grandma-safe `cozy` or Family Feud `unhinged` (the local default; demo packs play `cozy`). */
export type SpiceLevel = "cozy" | "unhinged";

/** Body of `PUT /api/gm/spice`. */
export interface SpiceSetting {
  spice: SpiceLevel;
}

/** Response of `GET`/`PUT /api/gm/spice`: the tone plus how the saved survey deck relates to it. */
export interface SpiceStatus extends SpiceSetting {
  /** The saved deck is exactly the starter deck for `spice`. */
  deckMatchesSpice: boolean;
  /** Saved answers to the current deck's questions (loading a preset would delete them). */
  deckAnswers: number;
  /** `PUT` only: the untouched, unanswered starter deck was swapped for the new tone's. */
  deckSwapped?: boolean;
}

/** A GM roster override for one written name (any of a respondent's `rawNames`). */
export interface FormsAliasOverride {
  rawName: string;
  /** Roster member this name really is; `null` ignores it (kept anonymous, never quoted). */
  memberId: string | null;
  /** Ignored names sharing a group stay ONE anonymous respondent. Defaults to `rawName`. */
  group?: string;
}

/** Body of `POST /api/gm/forms-csv/preview` (UTF-8 CSV, at most 2 MiB; 400 `invalid_csv`, 413 `too_large`). */
export interface FormsCsvPreviewRequest {
  csv: string;
  aliases?: FormsAliasOverride[];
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
  /** 0 (no match) … 1 (exact name or nickname, or a GM override). */
  confidence: number;
  /** Every distinct name this respondent wrote (merged submissions), `rawName` first. */
  rawNames: string[];
  /** The GM ignored this respondent: anonymous, never quoted, casts no vote. */
  ignored: boolean;
  submissions: number;
}

export interface MostLikelyVote {
  voterMemberId: string;
  targetMemberId: string;
}

export interface FormsMostLikelyCandidate {
  id: string;
  prompt: string;
  /** Importable picks per roster member, most first (multi-name answers count each name). */
  tally: Array<{ memberId: string; name: string; count: number }>;
  /** One vote per (matched respondent, matched pick): exactly what an import saves, so it equals `tally`. */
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
  /** Compatibility with older import responses. All playable rounds now play. */
  capped: CappedPool[];
}

export type ImportPool = "surveySays" | "whoWroteThat" | "mostLikely";

export interface CappedPool {
  pool: ImportPool;
  playing: number;
  total: number;
}

// ---------------------------------------------------------------------------
// DER-76: Family Feud boards (GM Studio on 3001; player pitches on /submit)
// ---------------------------------------------------------------------------

export type FeudBoardSource = "builtin" | "gm" | "player";

export interface FeudBoardAnswer {
  label: string;
  points: number;
}

/** A Family Feud board: 3–6 ranked answers whose points add up to 100. */
export interface FeudBoard {
  id: string;
  prompt: string;
  answers: FeudBoardAnswer[];
  source: FeudBoardSource;
  /** Built-ins only: the deck it plays in. */
  spice?: SpiceLevel;
  authorMemberId?: string;
  /** Only approved boards play (player pitches start unapproved). */
  approved: boolean;
  updatedAt?: string;
}

/** GM Studio's view of one board. */
export interface FeudBoardListItem extends FeudBoard {
  authorName?: string;
  /** A built-in the GM edited (DELETE restores it). */
  edited?: boolean;
}

/** `GET/POST /api/gm/feud-boards`, `PUT/DELETE /api/gm/feud-boards/:id`. */
export interface FeudBoardsResponse {
  /** Every board, the built-ins too while they are switched off. */
  boards: FeudBoardListItem[];
  /** DER-181: the built-in demo boards may play (`PUT /api/gm/feud-boards/builtins`). */
  includeBuiltins: boolean;
}

/** Body of `PUT /api/gm/feud-boards/builtins` and `PUT /api/gm/sentence-starters/builtins`. */
export interface BuiltinsToggleRequest {
  includeBuiltins: boolean;
}

/** Body of `POST /api/gm/feud-boards`. */
export interface CreateFeudBoardRequest {
  prompt: string;
  answers: FeudBoardAnswer[];
}

/** Body of POST /api/gm/feud-boards/:id/answers. */
export interface AppendFeudAnswerRequest {
  label: string;
  points: number;
}

/** Preview the server's transfer before ranking, keeping the editable row last. */
export function previewFeudAnswer(answers: FeudBoardAnswer[], added: AppendFeudAnswerRequest): FeudBoardAnswer[] {
  const rows = answers.map((a) => ({ ...a }));
  for (let i = 0; i < added.points && rows.length; i++) {
    const donor = rows.reduce((best, row) => row.points > best.points ? row : best);
    if (donor.points <= 1) break;
    donor.points--;
  }
  return [...rows, added];
}

/** Body of `PUT /api/gm/feud-boards/:id` (any subset). */
export interface UpdateFeudBoardRequest {
  prompt?: string;
  answers?: FeudBoardAnswer[];
  approved?: boolean;
}

/**
 * Body of `POST /api/submit/:token/feud-boards` and `PUT …/feud-boards/:id`:
 * 3–5 answers, most popular first (the server assigns the points).
 */
export interface PitchFeudBoardRequest {
  prompt: string;
  answers: string[];
}

/** DER-79: a "Finish the Sentence…" starter (one line, 10–140 characters, ideally with a `____`). */
export interface SentenceStarter {
  id: string;
  text: string;
  source: FeudBoardSource;
  /** Built-ins only: the deck it plays in. */
  spice?: SpiceLevel;
  authorMemberId?: string;
  /** Only approved starters play (player pitches start unapproved). */
  approved: boolean;
  updatedAt?: string;
}

/** GM Studio's view of one starter. */
export interface SentenceStarterListItem extends SentenceStarter {
  authorName?: string;
  /** A built-in the GM edited or toggled (DELETE restores it). */
  edited: boolean;
}

/** `GET/POST /api/gm/sentence-starters`, `PUT/DELETE /api/gm/sentence-starters/:id`. */
export interface SentenceStartersResponse {
  /** Every starter, the built-ins too while they are switched off. */
  starters: SentenceStarterListItem[];
  /** DER-181: the built-in demo starters may play (`PUT /api/gm/sentence-starters/builtins`). */
  includeBuiltins: boolean;
}

/** Body of `POST /api/gm/sentence-starters` and `POST|PUT /api/submit/:token/sentence-starters[/:id]`. */
export interface SentenceStarterRequest {
  text: string;
}

/** Body of `PUT /api/gm/sentence-starters/:id` (any subset). */
export interface UpdateSentenceStarterRequest {
  text?: string;
  approved?: boolean;
}

export const SENTENCE_STARTER_MIN_CHARS = 10;
export const SENTENCE_STARTER_MAX_CHARS = 140;
export const SENTENCE_STARTER_PITCH_LIMIT = 5;

export const FEUD_PITCH_MIN_ANSWERS = 3;
export const FEUD_PITCH_MAX_ANSWERS = 5;
export const FEUD_BOARD_MIN_ANSWERS = 3;
export const FEUD_BOARD_MAX_ANSWERS = 6;

export interface ApiErrorResponse {
  error: string;
  code: string;
}

export * from "./lobby";
export * from "./show";
export * from "./bingo";
export * from "./host";
export * from "./gmDevice";
