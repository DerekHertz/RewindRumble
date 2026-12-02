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

export interface AvatarConfig {
  bodyColor: ToyColorId;
  hat: ToyHatId;
  /** Relative URL served ONLY on localhost/LAN or scoped to the owning invite token */
  selfieUrl: string | null;
  /** Optional crop focal point (0..1) */
  cropCenter?: { x: number; y: number; zoom: number };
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
  limits: {
    maxPhotoBytes: number;
    maxVideoBytes: number;
    maxItemsPerMember: number;
  };
}

export interface UpdateAvatarRequest {
  bodyColor: ToyColorId;
  hat: ToyHatId;
  cropCenter?: { x: number; y: number; zoom: number };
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

export interface ApiErrorResponse {
  error: string;
  code: string;
}

export * from "./lobby";
