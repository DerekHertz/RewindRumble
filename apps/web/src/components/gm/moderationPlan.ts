import type { PromptSubmission, SubmissionItem } from "@rewind-rumble/protocol";

type Media = Pick<SubmissionItem, "status" | "assignedAct" | "kind" | "freezeAtSec" | "memberId">;
type Prompt = Pick<PromptSubmission, "status" | "assignedAct" | "memberId" | "category" | "aboutMemberId" | "answerText">;
export const RECEIPTS_CAP = 10;
export const FREEZE_CAP = 5;
export const HOT_SEAT_CAP = 10;

function roundRobin<T extends { memberId: string }>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.memberId) ?? [];
    group.push(item);
    groups.set(item.memberId, group);
  }
  const result: T[] = [];
  for (let i = 0; result.length < items.length; i++) {
    for (const group of groups.values()) if (group[i]) result.push(group[i]);
  }
  return result;
}

export function routedPrompts(prompts: Prompt[], members: { id: string }[]) {
  const roster = new Set(members.map((m) => m.id));
  return prompts.filter((p) => {
    if (p.status === "rejected" || p.assignedAct !== "hot-seat" || !p.answerText.replace(/\p{Cc}/gu, " ").trim()) return false;
    const about = p.category === "quote" || p.category === "award-nomination";
    return roster.has(p.memberId) || (about && !!p.aboutMemberId && roster.has(p.aboutMemberId));
  });
}

/** Match ShowDeck before the GM filters the list or switches tabs. */
export function moderationPlan(media: Media[], prompts: Prompt[], members: { id: string }[] = [], surveySays = 0) {
  const eligible = media.filter((m) => m.status !== "rejected");
  const answers = prompts.filter((p) => p.status !== "rejected");
  const freeze = eligible.filter((m) => m.kind === "video" &&
    (m.assignedAct === "freeze-frame" || (m.assignedAct === "unassigned" && m.freezeAtSec != null)));
  const receipts = [
    ...eligible.filter((m) => m.assignedAct === "receipts"),
    ...answers.filter((p) => p.assignedAct === "receipts"),
    ...roundRobin(eligible.filter((m) => m.assignedAct === "unassigned" && !freeze.includes(m))),
    ...roundRobin(answers.filter((p) => p.assignedAct === "unassigned")),
  ];
  // Who Wrote That goes first in each pair, then consumes any unused survey slots.
  const slots = HOT_SEAT_CAP - Math.min(surveySays, Math.floor(HOT_SEAT_CAP / 2));
  const hot = routedPrompts(prompts, members);
  const labels = new Map<Media | Prompt, string>();
  const mark = (items: (Media | Prompt)[], cap: number, act: string) =>
    items.forEach((item, i) => labels.set(item, i < cap ? "▶ Plays in " + act : "Over cap — won't play"));
  mark(receipts, RECEIPTS_CAP, "Act 1");
  mark(freeze, FREEZE_CAP, "Act 2");
  mark(hot, slots, "Hot Seat");
  for (const item of [...eligible, ...answers]) {
    if (item.assignedAct === "jeopardy") labels.set(item, "❓ Prioritized for Jeopardy");
  }
  const selected = receipts.slice(0, RECEIPTS_CAP);
  const scrapbook = eligible.filter((m) => m.kind === "photo" && !selected.includes(m) && m.assignedAct !== "jeopardy");
  for (const m of scrapbook) labels.set(m, m.assignedAct === "scrapbook" ? "🖼️ Lobby Scrapbook" : "🖼️ Overflow → Lobby Scrapbook");
  return { receipts: selected, freeze: freeze.slice(0, FREEZE_CAP), hot: hot.slice(0, slots), scrapbook, label: (item: Media | Prompt) => labels.get(item) };
}
