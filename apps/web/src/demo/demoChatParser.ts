/**
 * Tiny in-browser stand-in for the Rust `chat-parser` crate, used ONLY in offline Demo Mode so the
 * GM can preview the Wrapped Stats UI before the server exists. The real thing runs in Rust.
 * Like the Rust version it keeps nothing but aggregate counts — raw lines are discarded.
 */
import type { ChatParticipantStat, ChatStatsSummary } from "@rewind-rumble/protocol";
import type { ChatFormat } from "../api/client";

interface ChatMessage {
  at: Date;
  sender: string;
  text: string;
  media: boolean;
}

const EMOJI_RE =
  /(?:\p{Regional_Indicator}{2})|(?:\p{Extended_Pictographic}️?(?:\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}️?(?:\p{Emoji_Modifier})?)*)/gu;
const MEDIA_RE = /<media omitted>|<attached:|\b(image|video|photo|sticker|gif|audio) omitted\b/i;

const WHATSAPP_RE =
  /^‎?\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:[-–]\s*)?([^:]{1,60}?):\s?(.*)$/;

function toYear(n: number): number {
  return n < 100 ? 2000 + n : n;
}

function parseWhatsApp(text: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/[‎  ]/g, " ").trimEnd();
    const m = WHATSAPP_RE.exec(line.trimStart());
    if (!m) {
      const last = out[out.length - 1];
      if (last && line.trim()) last.text += `\n${line}`;
      continue;
    }
    const [, a, b, c, hh, mm, ss, ampm, sender, body] = m;
    let year: number;
    let month: number;
    let day: number;
    if (a.length === 4) {
      year = Number(a);
      month = Number(b);
      day = Number(c);
    } else {
      year = toYear(Number(c));
      const first = Number(a);
      const second = Number(b);
      // Default to M/D (US iPhones); flip when the first number can't be a month.
      if (first > 12) {
        day = first;
        month = second;
      } else {
        month = first;
        day = second;
      }
    }
    let hour = Number(hh) % 24;
    if (ampm) {
      const pm = /p/i.test(ampm);
      hour = (hour % 12) + (pm ? 12 : 0);
    }
    const at = new Date(year, month - 1, day, hour, Number(mm), Number(ss ?? 0));
    if (Number.isNaN(at.getTime())) continue;
    out.push({ at, sender: sender.trim(), text: body ?? "", media: MEDIA_RE.test(body ?? "") });
  }
  return out;
}

/** RFC-4180-ish CSV reader (quoted fields, escaped quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function findColumn(header: string[], candidates: string[]): number {
  const lower = header.map((h) => h.trim().toLowerCase());
  for (const c of candidates) {
    const idx = lower.indexOf(c);
    if (idx >= 0) return idx;
  }
  for (const c of candidates) {
    const idx = lower.findIndex((h) => h.includes(c));
    if (idx >= 0) return idx;
  }
  return -1;
}

function parseCsvChat(text: string, format: "imessage-csv" | "generic-csv"): ChatMessage[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const [header, ...body] = rows;
  const tsCol = findColumn(header, ["timestamp", "message date", "date", "datetime", "time", "sent"]);
  const senderCol = findColumn(
    header,
    format === "imessage-csv"
      ? ["sender name", "sender", "sender id", "from", "contact", "author", "name"]
      : ["sender", "author", "from", "name", "user"],
  );
  const textCol = findColumn(header, ["text", "message", "content", "body"]);
  const attachCol = findColumn(header, ["attachment", "attachments", "media"]);
  if (tsCol < 0 || senderCol < 0) throw new Error("Couldn't find date and sender columns in that CSV.");
  const out: ChatMessage[] = [];
  for (const r of body) {
    const at = new Date(r[tsCol] ?? "");
    if (Number.isNaN(at.getTime())) continue;
    const msgText = textCol >= 0 ? (r[textCol] ?? "") : "";
    const attach = attachCol >= 0 ? (r[attachCol] ?? "").trim() : "";
    out.push({
      at,
      sender: (r[senderCol] ?? "").trim() || "Me",
      text: msgText,
      media: attach.length > 0 || MEDIA_RE.test(msgText),
    });
  }
  return out;
}

interface DiscordMessage {
  timestamp?: string;
  author?: { name?: string; nickname?: string; username?: string };
  content?: string;
  attachments?: unknown[];
}

function parseDiscord(text: string): ChatMessage[] {
  const json = JSON.parse(text) as { messages?: DiscordMessage[] } | DiscordMessage[];
  const msgs = Array.isArray(json) ? json : (json.messages ?? []);
  const out: ChatMessage[] = [];
  for (const m of msgs) {
    const at = new Date(m.timestamp ?? "");
    if (Number.isNaN(at.getTime())) continue;
    out.push({
      at,
      sender: m.author?.nickname || m.author?.name || m.author?.username || "Unknown",
      text: m.content ?? "",
      media: Array.isArray(m.attachments) && m.attachments.length > 0,
    });
  }
  return out;
}

function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function topN(counts: Map<string, number>, n: number): Array<{ emoji: string; count: number }> {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([emoji, count]) => ({ emoji, count }));
}

function longestStreak(days: Set<string>): number {
  const sorted = [...days].sort();
  let best = 0;
  let run = 0;
  let prev: number | null = null;
  for (const key of sorted) {
    const [y, m, d] = key.split("-").map(Number);
    const t = Date.UTC(y, m - 1, d) / 86_400_000;
    run = prev !== null && t - prev === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return best;
}

function roundNice(n: number): number {
  if (n < 20) return n;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.round(n / mag) * mag;
}

export function summarizeChat(text: string, format: ChatFormat, yearFilter: number | null): ChatStatsSummary {
  let messages: ChatMessage[];
  switch (format) {
    case "whatsapp":
      messages = parseWhatsApp(text);
      break;
    case "discord-json":
      messages = parseDiscord(text);
      break;
    default:
      messages = parseCsvChat(text, format);
  }
  if (yearFilter != null) messages = messages.filter((m) => m.at.getFullYear() === yearFilter);

  const perDay = new Map<string, number>();
  const emojis = new Map<string, number>();
  const people = new Map<
    string,
    { stat: ChatParticipantStat; emojis: Map<string, number>; days: Set<string> }
  >();
  let totalWords = 0;
  let totalMedia = 0;

  for (const m of messages) {
    const key = dayKey(m.at);
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
    let p = people.get(m.sender);
    if (!p) {
      p = {
        stat: {
          name: m.sender,
          messageCount: 0,
          mediaCount: 0,
          wordCount: 0,
          topEmojis: [],
          nightOwlMessages: 0,
          longestStreakDays: 0,
        },
        emojis: new Map(),
        days: new Set(),
      };
      people.set(m.sender, p);
    }
    p.stat.messageCount++;
    p.days.add(key);
    if (m.media) {
      p.stat.mediaCount++;
      totalMedia++;
    }
    const words = m.media ? 0 : m.text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
    p.stat.wordCount += words;
    totalWords += words;
    if (m.at.getHours() < 5) p.stat.nightOwlMessages++;
    for (const e of m.text.match(EMOJI_RE) ?? []) {
      emojis.set(e, (emojis.get(e) ?? 0) + 1);
      p.emojis.set(e, (p.emojis.get(e) ?? 0) + 1);
    }
  }

  const participants = [...people.values()]
    .map((p) => ({ ...p.stat, topEmojis: topN(p.emojis, 3), longestStreakDays: longestStreak(p.days) }))
    .sort((a, b) => b.messageCount - a.messageCount || a.name.localeCompare(b.name));

  let busiestDay: ChatStatsSummary["busiestDay"] = null;
  for (const [date, count] of perDay) {
    if (!busiestDay || count > busiestDay.count || (count === busiestDay.count && date < busiestDay.date)) {
      busiestDay = { date, count };
    }
  }

  const topEmojis = topN(emojis, 8);
  const suggestedOverUnder: ChatStatsSummary["suggestedOverUnder"] = [];
  const yearLabel = yearFilter ?? "this year";
  if (messages.length > 0) {
    suggestedOverUnder.push({
      id: "ou-total-messages",
      question: `Over or under ${roundNice(messages.length).toLocaleString()} messages in the family chat in ${yearLabel}?`,
      answer: messages.length,
      unit: "messages",
    });
  }
  const top = participants[0];
  if (top) {
    suggestedOverUnder.push({
      id: "ou-top-chatter",
      question: `${top.name} was the chattiest. Over or under ${roundNice(top.messageCount).toLocaleString()} messages?`,
      answer: top.messageCount,
      unit: "messages",
    });
  }
  if (topEmojis[0]) {
    suggestedOverUnder.push({
      id: "ou-top-emoji",
      question: `How many times was ${topEmojis[0].emoji} sent? Over or under ${roundNice(topEmojis[0].count)}?`,
      answer: topEmojis[0].count,
      unit: "emojis",
    });
  }
  const owl = [...participants].sort((a, b) => b.nightOwlMessages - a.nightOwlMessages)[0];
  if (owl && owl.nightOwlMessages > 0) {
    suggestedOverUnder.push({
      id: "ou-night-owl",
      question: `${owl.name} texted between midnight and 5am. Over or under ${roundNice(owl.nightOwlMessages)} times?`,
      answer: owl.nightOwlMessages,
      unit: "late-night messages",
    });
  }
  if (busiestDay) {
    suggestedOverUnder.push({
      id: "ou-busiest-day",
      question: `On the busiest chat day (${busiestDay.date}), over or under ${roundNice(busiestDay.count)} messages?`,
      answer: busiestDay.count,
      unit: "messages",
    });
  }

  return {
    sourceFormat: format,
    parsedAt: new Date().toISOString(),
    yearFilter,
    totalMessages: messages.length,
    totalWords,
    totalMediaMentions: totalMedia,
    busiestDay,
    topEmojis,
    participants,
    suggestedOverUnder,
  };
}

/** Deterministic fictional WhatsApp export used by the "Try sample chat" button in Demo Mode. */
export function sampleWhatsAppExport(names: string[], year = 2026, count = 420): string {
  let seed = 20261;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const lines = [
    "Who's bringing the pie this year? 🥧",
    "LOL 😂😂",
    "Happy birthday!! 🎉🎂",
    "Running late, traffic 🚗",
    "<Media omitted>",
    "Grandpa fell asleep in the recliner again 😴",
    "Did anyone feed the cat?? 🐱",
    "Love you all ❤️",
    "Game night Friday? 🎲",
    "That's hilarious 🤣",
    "Look at this sunset 🌅",
    "Who took my charger",
    "👍",
    "Beach trip pics coming!",
  ];
  const out: string[] = [];
  const pool = names.length > 0 ? names : ["Nana", "Pops"];
  for (let i = 0; i < count; i++) {
    const dayOfYear = Math.floor(rand() * 360);
    const d = new Date(year, 0, 1 + dayOfYear, Math.floor(rand() * 24), Math.floor(rand() * 60));
    // Weight the first names a bit heavier so the leaderboard has a clear winner.
    const who = pool[Math.min(pool.length - 1, Math.floor(rand() ** 1.6 * pool.length))];
    const msg = lines[Math.floor(rand() * lines.length)];
    const h = d.getHours();
    const hr12 = h % 12 === 0 ? 12 : h % 12;
    out.push(
      `[${d.getMonth() + 1}/${d.getDate()}/${String(year).slice(2)}, ${hr12}:${String(d.getMinutes()).padStart(2, "0")}:00 ${h < 12 ? "AM" : "PM"}] ${who}: ${msg}`,
    );
  }
  return out.join("\n");
}
