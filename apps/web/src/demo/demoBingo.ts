/**
 * Demo Mode copy of `/api/gm/bingo*`: same validation and summaries as the Rust server,
 * seeded from the shared fictional `content/demo/bingo.json`. Lives only in this tab.
 */
import {
  BINGO_CELL_COUNT,
  BINGO_MAX_TEXT_CHARS,
  BINGO_MAX_TITLE_CHARS,
  computeBingoFamilyTotals,
  computeBingoSummary,
  createEmptyBingoCells,
  type BingoBoardResponse,
  type BingoCard,
  type BingoCell,
  type SaveBingoCardRequest,
  type SaveBingoCardResponse,
} from "@rewind-rumble/protocol";
import demoBingo from "../../../../content/demo/bingo.json";
import { ApiError, type UploadBingoProofInput } from "../api/client";

interface DemoBingoHost {
  memberName(memberId: string): string | undefined;
  year(): number;
  iso(): string;
  objectUrl(blob: Blob): string;
  nextId(prefix: string): string;
}

const clean = (s: string | undefined) => (s ?? "").replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").trim();

function tooLong(field: string, max: number): never {
  throw new ApiError(400, "field_too_long", `${field} must be at most ${max} characters`);
}

export class DemoBingo {
  private cards: Record<string, BingoCard> = {};
  private media: Record<string, { memberId: string; url: string }> = {};

  constructor(private readonly host: DemoBingoHost) {}

  /** Mirrors seeding the demo family: every fictional card, no proof photos. */
  seed(): void {
    this.cards = {};
    this.media = {};
    for (const card of demoBingo.cards) {
      if (this.host.memberName(card.memberId) === undefined) continue;
      this.cards[card.memberId] = {
        memberId: card.memberId,
        title: card.title,
        cells: this.validCells(card.memberId, card.cells),
        updatedAt: this.host.iso(),
      };
    }
  }

  forgetMember(memberId: string): void {
    delete this.cards[memberId];
    for (const [id, m] of Object.entries(this.media)) if (m.memberId === memberId) delete this.media[id];
  }

  board(): BingoBoardResponse {
    const summaries = Object.fromEntries(Object.entries(this.cards).map(([id, c]) => [id, computeBingoSummary(c.cells)]));
    return structuredClone({ cards: this.cards, summaries, familyTotals: computeBingoFamilyTotals(summaries) });
  }

  save(memberId: string, req: SaveBingoCardRequest): SaveBingoCardResponse {
    const name = this.requireMember(memberId);
    const title = clean(req.title).replace(/\n/g, " ");
    if (title.length > BINGO_MAX_TITLE_CHARS) tooLong("title", BINGO_MAX_TITLE_CHARS);
    const card: BingoCard = {
      memberId,
      title: title || `${name}'s ${this.host.year()} Bingo`,
      cells: this.validCells(memberId, req.cells),
      updatedAt: this.host.iso(),
    };
    this.cards[memberId] = card;
    this.pruneMedia(memberId);
    return structuredClone({ card, summary: computeBingoSummary(card.cells) });
  }

  remove(memberId: string): void {
    this.requireMember(memberId);
    delete this.cards[memberId];
    this.pruneMedia(memberId);
  }

  uploadProof({ memberId, index, file }: UploadBingoProofInput): SaveBingoCardResponse {
    const name = this.requireMember(memberId);
    if (!Number.isInteger(index) || index < 0 || index >= BINGO_CELL_COUNT) {
      throw new ApiError(400, "invalid_cell", "Cell index must be 0–24");
    }
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) {
      throw new ApiError(400, "unsupported_file_type", "Proof pictures must be a JPEG, PNG, WebP or HEIC photo");
    }
    const id = this.host.nextId("bingo-proof");
    this.media[id] = { memberId, url: this.host.objectUrl(file) };
    const card = this.cards[memberId] ?? {
      memberId,
      title: `${name}'s ${this.host.year()} Bingo`,
      cells: createEmptyBingoCells(),
      updatedAt: "",
    };
    card.cells[index] = { ...card.cells[index], mediaId: id };
    card.updatedAt = this.host.iso();
    this.cards[memberId] = card;
    this.pruneMedia(memberId);
    return structuredClone({ card, summary: computeBingoSummary(card.cells) });
  }

  mediaUrl(mediaId: string): string {
    return this.media[mediaId]?.url ?? "";
  }

  private requireMember(memberId: string): string {
    const name = this.host.memberName(memberId);
    if (name === undefined) throw new ApiError(404, "not_found", "Not found");
    return name;
  }

  private validCells(memberId: string, cells: readonly BingoCell[]): BingoCell[] {
    if (cells.length !== BINGO_CELL_COUNT) {
      throw new ApiError(400, "invalid_body", `cells: invalid length ${cells.length}, expected an array of length 25`);
    }
    return cells.map((c, i) => {
      const out: BingoCell = { text: clean(c.text), completed: c.completed === true };
      const note = clean(c.progressNote);
      const revised = clean(c.revisedFrom);
      for (const [field, v] of [["text", out.text], ["progressNote", note], ["revisedFrom", revised]] as const) {
        if (v.length > BINGO_MAX_TEXT_CHARS) tooLong(field, BINGO_MAX_TEXT_CHARS);
      }
      if (c.freeSpace) out.freeSpace = true;
      if (note) out.progressNote = note;
      if (revised) out.revisedFrom = revised;
      if (c.mediaId) {
        if (this.media[c.mediaId]?.memberId !== memberId) {
          throw new ApiError(400, "unknown_media", `Square ${i + 1} points at a proof photo that doesn't exist`);
        }
        out.mediaId = c.mediaId;
      }
      if (c.highlight) out.highlight = true;
      return out;
    });
  }

  private pruneMedia(memberId: string): void {
    const used = new Set((this.cards[memberId]?.cells ?? []).map((c) => c.mediaId));
    for (const [id, m] of Object.entries(this.media)) {
      if (m.memberId === memberId && !used.has(id)) delete this.media[id];
    }
  }
}
