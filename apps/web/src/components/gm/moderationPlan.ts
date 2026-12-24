import type { PromptSubmission, SubmissionItem } from "@rewind-rumble/protocol";

type Media = Pick<SubmissionItem, "status" | "assignedAct" | "kind" | "freezeAtSec" | "memberId">;
type Prompt = Pick<PromptSubmission, "status" | "assignedAct" | "memberId" | "category" | "aboutMemberId" | "aboutName" | "answerText">;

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
    return roster.has(p.memberId) || (about && (!!p.aboutName?.trim() || (!!p.aboutMemberId && roster.has(p.aboutMemberId))));
  });
}

/** Match ShowDeck before the GM filters the list or switches tabs. */
export function moderationPlan(media: Media[], prompts: Prompt[], members: { id: string }[] = []) {
  const eligible = media.filter((m) => m.status !== "rejected");
  const answers = prompts.filter((p) => p.status !== "rejected");
  const freeze = eligible.filter((m) => m.kind === "video" &&
    (m.assignedAct === "freeze-frame" || (m.assignedAct === "unassigned" && m.freezeAtSec != null)));
  const receipts = [
    ...eligible.filter((m) => m.assignedAct === "receipts"),
    ...answers.filter((p) => p.assignedAct === "receipts"),
    ...roundRobin(eligible.filter((m) => m.assignedAct === "unassigned" && !freeze.includes(m))),
  ];
  if (!receipts.length) receipts.push(...roundRobin(answers.filter((p) => p.assignedAct === "unassigned")));
  const hot = routedPrompts(prompts, members);
  const labels = new Map<Media | Prompt, string>();
  for (const item of receipts) labels.set(item, "▶ Plays in Act 1");
  for (const item of freeze) labels.set(item, "▶ Plays in Act 2");
  for (const item of hot) labels.set(item, "▶ Plays in Hot Seat");
  for (const item of [...eligible, ...answers]) {
    if (item.assignedAct === "jeopardy") labels.set(item, "❓ Prioritized for Jeopardy");
  }
  const scrapbook = eligible.filter((m) => m.kind === "photo" && !receipts.includes(m) && m.assignedAct !== "jeopardy");
  for (const m of scrapbook) labels.set(m, "🖼️ Lobby Scrapbook");
  return { receipts, freeze, hot, scrapbook, label: (item: Media | Prompt) => labels.get(item) };
}
