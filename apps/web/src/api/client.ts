import type {
  BingoBoardResponse,
  CustomBoard,
  ShowLineup,
  ChatStatsSummary,
  BuiltinsToggleRequest,
  AppendFeudAnswerRequest,
  CreateFeudBoardRequest,
  CreateMemberRequest,
  CreatePromptRequest,
  FamilyMember,
  FeudBoard,
  FeudBoardsResponse,
  GmStudioOverview,
  InviteRecord,
  LoadSurveyPresetRequest,
  ModerateItemRequest,
  PitchFeudBoardRequest,
  SentenceStarter,
  SentenceStarterRequest,
  SentenceStartersResponse,
  UpdateSentenceStarterRequest,
  PromptSubmission,
  SaveBingoCardRequest,
  SaveBingoCardResponse,
  SaveSurveyQuestionsRequest,
  SubmissionItem,
  SubmitSessionResponse,
  SurveyAnswer,
  SurveyPresetId,
  UpdateAvatarRequest,
  UpdateFeudBoardRequest,
  UpsertSurveyAnswerRequest,
} from "@rewind-rumble/protocol";
import { goToGmPairPage, isGmUnpaired } from "../lib/gmPairRedirect";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ChatFormat = ChatStatsSummary["sourceFormat"];

export const CHAT_FORMATS: ChatFormat[] = ["whatsapp", "imessage-csv", "discord-json", "generic-csv"];

/** Body of `POST /api/gm/settings` (not exported by the protocol package, so defined here). */
export interface GmSettingsRequest {
  eventTitle?: string;
  year?: number;
  blindBoxMode?: boolean;
  tunnelSubmitBaseUrl?: string | null;
}

export interface HealthResponse {
  status: "ok";
  mode: "gm" | "submit-only";
  version: string;
  /** Random per server boot (the quick tunnel's self-probe matches it). */
  instance?: string;
}

export interface ApiRequest {
  method: HttpMethod;
  path: string;
  json?: unknown;
  form?: FormData;
  /** Upload progress callback (0..1). Only honoured for multipart uploads. */
  onUploadProgress?: (fraction: number) => void;
  /** Cancels a fetch (e.g. a stale initial load); the call then rejects with `ApiError` code `aborted`. */
  signal?: AbortSignal;
}

export type Transport = <T>(req: ApiRequest) => Promise<T>;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The parsed error body, for endpoints that add fields (e.g. a 409's live `answerCount`). */
  readonly body: unknown;
  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface UploadMediaInput {
  file: Blob;
  fileName?: string;
  happenedAt?: string | null;
  caption?: string;
  triviaPrompt?: string;
}

export interface ParseChatInput {
  file: Blob;
  fileName?: string;
  format: ChatFormat;
  year?: number | null;
}

export interface UploadBingoProofInput {
  memberId: string;
  /** Square 0–24, row-major. */
  index: number;
  file: Blob;
  fileName?: string;
}

export interface SubmitApi {
  getSession(token: string): Promise<SubmitSessionResponse>;
  updateAvatar(token: string, req: UpdateAvatarRequest): Promise<FamilyMember>;
  uploadSelfie(token: string, file: Blob, fileName?: string): Promise<FamilyMember>;
  uploadMedia(
    token: string,
    input: UploadMediaInput,
    onProgress?: (fraction: number) => void,
  ): Promise<SubmissionItem>;
  deleteMedia(token: string, itemId: string): Promise<void>;
  createPrompt(token: string, req: CreatePromptRequest): Promise<PromptSubmission>;
  deletePrompt(token: string, promptId: string): Promise<void>;
  /** Creates or replaces this player's answer to one survey question. */
  upsertSurveyAnswer(token: string, questionId: string, req: UpsertSurveyAnswerRequest): Promise<SurveyAnswer>;
  /** Clears this player's own answer to one survey question. */
  deleteSurveyAnswer(token: string, questionId: string): Promise<void>;
  /** DER-76: pitch a Family Feud board (3–5 answers, best first); it waits for the GM's approval. */
  pitchFeudBoard(token: string, req: PitchFeudBoardRequest): Promise<FeudBoard>;
  /** Edits this player's own pitch (it goes back to the GM for approval). */
  updateFeudPitch(token: string, boardId: string, req: PitchFeudBoardRequest): Promise<FeudBoard>;
  deleteFeudPitch(token: string, boardId: string): Promise<void>;
  /** DER-79: pitch a "Finish the Sentence…" starter; it waits for the GM's approval. */
  pitchSentenceStarter(token: string, req: SentenceStarterRequest): Promise<SentenceStarter>;
  /** Edits this player's own starter (it goes back to the GM for approval). */
  updateSentenceStarter(token: string, starterId: string, req: SentenceStarterRequest): Promise<SentenceStarter>;
  deleteSentenceStarter(token: string, starterId: string): Promise<void>;
  /** URL of this token's own selfie (`GET /api/submit/:token/avatar/selfie`). */
  selfieUrl(token: string, member: FamilyMember): string | null;
  /** URL of one of this token's own media files. */
  mediaFileUrl(token: string, item: SubmissionItem): string;
}

export interface GmApi {
  lineup?(): Promise<ShowLineup>;
  jeopardyBoard?(): Promise<CustomBoard>;
  saveJeopardyBoard?(board: CustomBoard): Promise<CustomBoard>;
  getOverview(): Promise<GmStudioOverview>;
  updateSettings(req: GmSettingsRequest): Promise<GmStudioOverview>;
  createMember(req: CreateMemberRequest): Promise<{ member: FamilyMember; invite: InviteRecord }>;
  rotateToken(memberId: string): Promise<InviteRecord>;
  deleteMember(memberId: string): Promise<void>;
  moderateMedia(itemId: string, req: ModerateItemRequest): Promise<SubmissionItem>;
  deleteMedia(itemId: string): Promise<void>;
  moderatePrompt(promptId: string, req: ModerateItemRequest): Promise<PromptSubmission>;
  deletePrompt(promptId: string): Promise<void>;
  parseChatStats(input: ParseChatInput): Promise<ChatStatsSummary>;
  seedDemo(opts?: { force?: boolean }): Promise<void>;
  /** Replaces the whole ordered survey deck. */
  saveSurveyQuestions(req: SaveSurveyQuestionsRequest): Promise<GmStudioOverview>;
  /**
   * Loads a built-in starter deck in place of the current one. With `expectAnswerCount`, the server
   * refuses (409 `answers_exist`) if more answers exist than that, and changes nothing.
   */
  loadSurveyPreset(preset: SurveyPresetId, expectAnswerCount?: number): Promise<GmStudioOverview>;
  /** DER-76: every Family Feud board (player pitches, the GM's own, the built-ins). */
  listFeudBoards(): Promise<FeudBoardsResponse>;
  createFeudBoard(req: CreateFeudBoardRequest): Promise<FeudBoardsResponse>;
  appendFeudBoardAnswer(boardId: string, req: AppendFeudAnswerRequest): Promise<FeudBoardsResponse>;
  /** Edits a board, or approves / benches it; a built-in keeps the edit as an override. */
  updateFeudBoard(boardId: string, req: UpdateFeudBoardRequest): Promise<FeudBoardsResponse>;
  /** Deletes a GM or player board; on a built-in, restores the original. */
  deleteFeudBoard(boardId: string): Promise<FeudBoardsResponse>;
  /** DER-181: switches every built-in demo board on or off; edits to single built-ins are kept. */
  setFeudBuiltins(includeBuiltins: boolean): Promise<FeudBoardsResponse>;
  /** DER-79: every Finish the Sentence starter (player pitches, the GM's own, the built-ins). */
  listSentenceStarters(): Promise<SentenceStartersResponse>;
  createSentenceStarter(req: SentenceStarterRequest): Promise<SentenceStartersResponse>;
  /** Edits a starter, or approves / benches it; a built-in keeps the edit as an override. */
  updateSentenceStarter(starterId: string, req: UpdateSentenceStarterRequest): Promise<SentenceStartersResponse>;
  /** Deletes a GM or player starter; on a built-in, restores the original. */
  deleteSentenceStarter(starterId: string): Promise<SentenceStartersResponse>;
  /** DER-181: switches every built-in demo starter on or off; edits to single built-ins are kept. */
  setSentenceStarterBuiltins(includeBuiltins: boolean): Promise<SentenceStartersResponse>;
  /** Every 2026 Goal Bingo card, with per-card summaries and family totals. */
  getBingo(): Promise<BingoBoardResponse>;
  /** Creates or replaces one member's card. */
  saveBingoCard(memberId: string, req: SaveBingoCardRequest): Promise<SaveBingoCardResponse>;
  deleteBingoCard(memberId: string): Promise<void>;
  /** Attaches a proof photo / reaction meme to one square (replacing any previous one). */
  uploadBingoProof(input: UploadBingoProofInput): Promise<SaveBingoCardResponse>;
  /** URL of a square's proof photo (`GET /api/gm/media/:mediaId/file`). */
  bingoMediaUrl(mediaId: string): string;
  /** `GET /api/gm/media/:itemId/file` (Range-capable for video scrubbing). */
  mediaFileUrl(item: SubmissionItem): string;
  /** `GET /api/gm/members/:memberId/selfie`, or null when no selfie was uploaded. */
  memberSelfieUrl(member: FamilyMember): string | null;
}

export interface ApiClient {
  kind: "live" | "demo";
  health(): Promise<HealthResponse>;
  submit: SubmitApi;
  gm: GmApi;
}

const enc = encodeURIComponent;

/** Every contract path in one place (tests assert against these). */
export const paths = {
  health: () => "/api/health",
  submit: {
    session: (token: string) => `/api/submit/${enc(token)}/session`,
    avatar: (token: string) => `/api/submit/${enc(token)}/avatar`,
    selfie: (token: string) => `/api/submit/${enc(token)}/avatar/selfie`,
    media: (token: string) => `/api/submit/${enc(token)}/media`,
    mediaItem: (token: string, itemId: string) => `/api/submit/${enc(token)}/media/${enc(itemId)}`,
    mediaFile: (token: string, itemId: string) => `/api/submit/${enc(token)}/media/${enc(itemId)}/file`,
    prompts: (token: string) => `/api/submit/${enc(token)}/prompts`,
    prompt: (token: string, promptId: string) => `/api/submit/${enc(token)}/prompts/${enc(promptId)}`,
    surveyAnswer: (token: string, questionId: string) => `/api/submit/${enc(token)}/survey/${enc(questionId)}`,
    feudBoards: (token: string) => `/api/submit/${enc(token)}/feud-boards`,
    feudBoard: (token: string, boardId: string) => `/api/submit/${enc(token)}/feud-boards/${enc(boardId)}`,
    sentenceStarters: (token: string) => `/api/submit/${enc(token)}/sentence-starters`,
    sentenceStarter: (token: string, starterId: string) => `/api/submit/${enc(token)}/sentence-starters/${enc(starterId)}`,
  },
  gm: {
    overview: () => "/api/gm/overview",
    settings: () => "/api/gm/settings",
    members: () => "/api/gm/members",
    member: (memberId: string) => `/api/gm/members/${enc(memberId)}`,
    rotateToken: (memberId: string) => `/api/gm/members/${enc(memberId)}/rotate-token`,
    memberSelfie: (memberId: string) => `/api/gm/members/${enc(memberId)}/selfie`,
    mediaItem: (itemId: string) => `/api/gm/media/${enc(itemId)}`,
    mediaFile: (itemId: string) => `/api/gm/media/${enc(itemId)}/file`,
    prompt: (promptId: string) => `/api/gm/prompts/${enc(promptId)}`,
    chatStatsParse: () => "/api/gm/chat-stats/parse",
    seedDemo: (force = false) => (force ? "/api/gm/seed-demo?force=true" : "/api/gm/seed-demo"),
    surveyQuestions: () => "/api/gm/survey/questions",
    surveyPreset: () => "/api/gm/survey/preset",
    lineup: () => "/api/gm/lineup",
    jeopardyBoard: () => "/api/gm/jeopardy-board",
    feudBoards: () => "/api/gm/feud-boards",
    feudBuiltins: () => "/api/gm/feud-boards/builtins",
    feudBoardAnswers: (boardId: string) => `/api/gm/feud-boards/${enc(boardId)}/answers`,
    feudBoard: (boardId: string) => `/api/gm/feud-boards/${enc(boardId)}`,
    sentenceStarters: () => "/api/gm/sentence-starters",
    sentenceStarterBuiltins: () => "/api/gm/sentence-starters/builtins",
    sentenceStarter: (starterId: string) => `/api/gm/sentence-starters/${enc(starterId)}`,
    bingo: () => "/api/gm/bingo",
    bingoCard: (memberId: string) => `/api/gm/bingo/${enc(memberId)}`,
    bingoCellMedia: (memberId: string, index: number) => `/api/gm/bingo/${enc(memberId)}/cell/${index}/media`,
  },
} as const;

/** Cache-buster so a freshly uploaded selfie replaces the old one in <img>/textures. */
export function withVersion(url: string, version: string | number | undefined): string {
  if (version === undefined || version === "" || url.startsWith("blob:") || url.startsWith("data:")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${enc(String(version))}`;
}

export function buildMediaForm(input: UploadMediaInput): FormData {
  const form = new FormData();
  form.append("file", input.file, input.fileName ?? fileNameOf(input.file, "upload"));
  if (input.happenedAt?.trim()) form.append("happenedAt", input.happenedAt.trim());
  const caption = input.caption?.trim();
  if (caption) form.append("caption", caption);
  const trivia = input.triviaPrompt?.trim();
  if (trivia) form.append("triviaPrompt", trivia);
  return form;
}

export function buildChatForm(input: ParseChatInput): FormData {
  const form = new FormData();
  form.append("file", input.file, input.fileName ?? fileNameOf(input.file, "chat-export"));
  form.append("format", input.format);
  if (input.year != null && Number.isFinite(input.year)) form.append("year", String(input.year));
  return form;
}

function fileNameOf(blob: Blob, fallback: string): string {
  const name = (blob as Partial<File>).name;
  return typeof name === "string" && name.length > 0 ? name : fallback;
}

export function createApiClient(transport: Transport): ApiClient {
  const submit: SubmitApi = {
    getSession: (token) => transport({ method: "GET", path: paths.submit.session(token) }),
    updateAvatar: (token, req) => transport({ method: "PUT", path: paths.submit.avatar(token), json: req }),
    uploadSelfie: (token, file, fileName) => {
      const form = new FormData();
      form.append("file", file, fileName ?? fileNameOf(file, "selfie.jpg"));
      return transport({ method: "POST", path: paths.submit.selfie(token), form });
    },
    uploadMedia: (token, input, onProgress) =>
      transport({
        method: "POST",
        path: paths.submit.media(token),
        form: buildMediaForm(input),
        onUploadProgress: onProgress,
      }),
    deleteMedia: (token, itemId) => transport({ method: "DELETE", path: paths.submit.mediaItem(token, itemId) }),
    createPrompt: (token, req) => transport({ method: "POST", path: paths.submit.prompts(token), json: req }),
    deletePrompt: (token, promptId) =>
      transport({ method: "DELETE", path: paths.submit.prompt(token, promptId) }),
    upsertSurveyAnswer: (token, questionId, req) =>
      transport({ method: "PUT", path: paths.submit.surveyAnswer(token, questionId), json: req }),
    deleteSurveyAnswer: async (token, questionId) => {
      await transport({ method: "DELETE", path: paths.submit.surveyAnswer(token, questionId) });
    },
    pitchFeudBoard: (token, req) => transport({ method: "POST", path: paths.submit.feudBoards(token), json: req }),
    updateFeudPitch: (token, boardId, req) => transport({ method: "PUT", path: paths.submit.feudBoard(token, boardId), json: req }),
    pitchSentenceStarter: (token, req) => transport({ method: "POST", path: paths.submit.sentenceStarters(token), json: req }),
    updateSentenceStarter: (token, starterId, req) => transport({ method: "PUT", path: paths.submit.sentenceStarter(token, starterId), json: req }),
    deleteSentenceStarter: async (token, starterId) => {
      await transport({ method: "DELETE", path: paths.submit.sentenceStarter(token, starterId) });
    },
    deleteFeudPitch: async (token, boardId) => {
      await transport({ method: "DELETE", path: paths.submit.feudBoard(token, boardId) });
    },
    selfieUrl: (token, member) =>
      member.avatar.selfieUrl ? paths.submit.selfie(token) : null,
    mediaFileUrl: (token, item) => paths.submit.mediaFile(token, item.id),
  };

  const gm: GmApi = {
    getOverview: () => transport({ method: "GET", path: paths.gm.overview() }),
    updateSettings: (req) => transport({ method: "POST", path: paths.gm.settings(), json: req }),
    createMember: (req) => transport({ method: "POST", path: paths.gm.members(), json: req }),
    rotateToken: (memberId) => transport({ method: "POST", path: paths.gm.rotateToken(memberId) }),
    deleteMember: (memberId) => transport({ method: "DELETE", path: paths.gm.member(memberId) }),
    moderateMedia: (itemId, req) => transport({ method: "PATCH", path: paths.gm.mediaItem(itemId), json: req }),
    deleteMedia: (itemId) => transport({ method: "DELETE", path: paths.gm.mediaItem(itemId) }),
    moderatePrompt: (promptId, req) => transport({ method: "PATCH", path: paths.gm.prompt(promptId), json: req }),
    deletePrompt: (promptId) => transport({ method: "DELETE", path: paths.gm.prompt(promptId) }),
    parseChatStats: (input) =>
      transport({ method: "POST", path: paths.gm.chatStatsParse(), form: buildChatForm(input) }),
    seedDemo: async (opts) => {
      await transport({ method: "POST", path: paths.gm.seedDemo(opts?.force) });
    },
    saveSurveyQuestions: (req) => transport({ method: "PUT", path: paths.gm.surveyQuestions(), json: req }),
    loadSurveyPreset: (preset, expectAnswerCount) =>
      transport({
        method: "POST",
        path: paths.gm.surveyPreset(),
        json: (expectAnswerCount === undefined ? { preset } : { preset, expectAnswerCount }) satisfies LoadSurveyPresetRequest,
      }),
    lineup: () => transport({ method: "GET", path: paths.gm.lineup() }),
    jeopardyBoard: () => transport({ method: "GET", path: paths.gm.jeopardyBoard() }),
    saveJeopardyBoard: (board) => transport({ method: "PUT", path: paths.gm.jeopardyBoard(), json: board }),
    listFeudBoards: () => transport({ method: "GET", path: paths.gm.feudBoards() }),
    createFeudBoard: (req) => transport({ method: "POST", path: paths.gm.feudBoards(), json: req }),
    appendFeudBoardAnswer: (boardId, req) => transport({ method: "POST", path: paths.gm.feudBoardAnswers(boardId), json: req }),
    updateFeudBoard: (boardId, req) => transport({ method: "PUT", path: paths.gm.feudBoard(boardId), json: req }),
    deleteFeudBoard: (boardId) => transport({ method: "DELETE", path: paths.gm.feudBoard(boardId) }),
    setFeudBuiltins: (includeBuiltins) =>
      transport({ method: "PUT", path: paths.gm.feudBuiltins(), json: { includeBuiltins } satisfies BuiltinsToggleRequest }),
    listSentenceStarters: () => transport({ method: "GET", path: paths.gm.sentenceStarters() }),
    createSentenceStarter: (req) => transport({ method: "POST", path: paths.gm.sentenceStarters(), json: req }),
    updateSentenceStarter: (starterId, req) => transport({ method: "PUT", path: paths.gm.sentenceStarter(starterId), json: req }),
    deleteSentenceStarter: (starterId) => transport({ method: "DELETE", path: paths.gm.sentenceStarter(starterId) }),
    setSentenceStarterBuiltins: (includeBuiltins) =>
      transport({ method: "PUT", path: paths.gm.sentenceStarterBuiltins(), json: { includeBuiltins } satisfies BuiltinsToggleRequest }),
    getBingo: () => transport({ method: "GET", path: paths.gm.bingo() }),
    saveBingoCard: (memberId, req) => transport({ method: "PUT", path: paths.gm.bingoCard(memberId), json: req }),
    deleteBingoCard: async (memberId) => {
      await transport({ method: "DELETE", path: paths.gm.bingoCard(memberId) });
    },
    uploadBingoProof: ({ memberId, index, file, fileName }) => {
      const form = new FormData();
      form.append("file", file, fileName ?? fileNameOf(file, "proof.jpg"));
      return transport({ method: "POST", path: paths.gm.bingoCellMedia(memberId, index), form });
    },
    bingoMediaUrl: (mediaId) => paths.gm.mediaFile(mediaId),
    mediaFileUrl: (item) => paths.gm.mediaFile(item.id),
    memberSelfieUrl: (member) =>
      member.avatar.selfieUrl ? paths.gm.memberSelfie(member.id) : null,
  };

  return {
    kind: "live",
    health: () => transport({ method: "GET", path: paths.health() }),
    submit,
    gm,
  };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function parseBody<T>(status: number, statusText: string, text: string): T {
  let body: unknown = undefined;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (status < 200 || status >= 300) {
    const err = (body ?? {}) as Partial<{ error: string; code: string }>;
    // DER-86: this device isn't (or is no longer) paired for the Game Master: off to the pair page.
    if (isGmUnpaired(status, err.code)) goToGmPairPage();
    throw new ApiError(
      status,
      typeof err.code === "string" ? err.code : `http_${status}`,
      typeof err.error === "string" ? err.error : statusText || `Request failed (${status})`,
      body,
    );
  }
  return body as T;
}

/**
 * Default transport: `fetch` for everything, `XMLHttpRequest` for multipart uploads that want
 * progress (fetch can't report upload progress in today's browsers).
 */
export function createFetchTransport(baseUrl = "", fetchImpl?: FetchLike): Transport {
  const base = baseUrl.replace(/\/+$/, "");
  const doFetch: FetchLike = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  return async function transport<T>(req: ApiRequest): Promise<T> {
    const url = `${base}${req.path}`;
    if (req.form && req.onUploadProgress && typeof XMLHttpRequest !== "undefined" && !fetchImpl) {
      return xhrUpload<T>(req.method, url, req.form, req.onUploadProgress);
    }
    const init: RequestInit = { method: req.method, headers: { Accept: "application/json" }, signal: req.signal };
    if (req.form) {
      init.body = req.form;
    } else if (req.json !== undefined) {
      init.body = JSON.stringify(req.json);
      init.headers = { ...init.headers, "Content-Type": "application/json" };
    }
    let res: Response;
    try {
      res = await doFetch(url, init);
    } catch (e) {
      if (req.signal?.aborted) throw new ApiError(0, "aborted", "Request cancelled");
      throw new ApiError(0, "network", e instanceof Error ? e.message : "Network error");
    }
    const out = parseBody<T>(res.status, res.statusText, await res.text());
    req.onUploadProgress?.(1);
    return out;
  };
}

function xhrUpload<T>(method: HttpMethod, url: string, form: FormData, onProgress: (f: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) onProgress(Math.min(1, ev.loaded / ev.total));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Network error — check your connection and try again."));
    xhr.onload = () => {
      onProgress(1);
      try {
        resolve(parseBody<T>(xhr.status, xhr.statusText, xhr.responseText ?? ""));
      } catch (e) {
        reject(e);
      }
    };
    xhr.send(form);
  });
}

export function createLiveApiClient(baseUrl = ""): ApiClient {
  return createApiClient(createFetchTransport(baseUrl));
}

/** Friendly, jargon-free message for any thrown error. */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return "We couldn't reach the game server. Check your internet and try again.";
    if (e.status === 413) return "That file is too big. Try a shorter video or a smaller photo.";
    if (e.status === 404) return "We couldn't find that anymore. It may have been removed.";
    if (e.status === 429) return "Whoa, that's a lot of drops! You've hit the limit for now.";
    return e.message || "Something went wrong. Please try again.";
  }
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong. Please try again.";
}
