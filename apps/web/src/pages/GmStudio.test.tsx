import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GmStudioOverview } from "@rewind-rumble/protocol";
import type { ApiClient, GmSettingsRequest } from "../api/client";
import { createDemoClient, DemoStore } from "../demo/demoStore";
import { createTitleSaves, EventTitleEditor, eventTitleProblem, MAX_EVENT_TITLE_CHARS, saveEventTitle } from "./GmStudio";

function fakeApi(answer: (req: GmSettingsRequest) => Promise<GmStudioOverview>) {
  const sent: GmSettingsRequest[] = [];
  const api = { gm: { updateSettings: (req: GmSettingsRequest) => (sent.push(req), answer(req)) } } as unknown as Pick<ApiClient, "gm">;
  return { api, sent };
}

describe("DER-180: the GM Studio event title editor", () => {
  it("checks the title the way the server does: 1–120 characters after trimming, no control characters", () => {
    expect(eventTitleProblem("Hertzell Rewind 2026")).toBeNull();
    expect(eventTitleProblem("   ")).toMatch(/title/);
    expect(eventTitleProblem("x".repeat(MAX_EVENT_TITLE_CHARS))).toBeNull();
    expect(eventTitleProblem(` ${"x".repeat(MAX_EVENT_TITLE_CHARS)} `)).toBeNull();
    expect(eventTitleProblem("x".repeat(MAX_EVENT_TITLE_CHARS + 1))).toMatch(/120/);
    expect(eventTitleProblem("Line one\nline two")).toMatch(/plain text/);
  });

  it("saves the trimmed title through POST /api/gm/settings and returns the new overview", async () => {
    const { api, sent } = fakeApi(async (req) => ({ eventTitle: req.eventTitle }) as GmStudioOverview);
    const r = await saveEventTitle(api, "  Rewind Rumble: The Sequel ");
    expect(sent).toEqual([{ eventTitle: "Rewind Rumble: The Sequel" }]);
    expect(r).toEqual({ ok: true, overview: { eventTitle: "Rewind Rumble: The Sequel" } });
  });

  it("a bad title never reaches the server; a server refusal comes back as the error to show", async () => {
    const { api, sent } = fakeApi(async () => {
      throw new Error("eventTitle must be 1–120 characters");
    });
    expect(await saveEventTitle(api, "")).toEqual({ ok: false, error: expect.stringMatching(/title/) });
    expect(sent).toEqual([]);
    const refused = await saveEventTitle(api, "Fine title");
    expect(refused.ok).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("Demo Mode keeps working: the demo store saves the title too", async () => {
    const demo = createDemoClient(new DemoStore({ sampleContent: false }));
    const r = await saveEventTitle(demo, "Demo Family Night");
    expect(r.ok && r.overview.eventTitle).toBe("Demo Family Night");
    expect((await demo.gm.getOverview()).eventTitle).toBe("Demo Family Night");
  });

  it("shows the title with an Edit button, and Save / Cancel while editing (no UTF-16 maxLength cut)", () => {
    const view = renderToStaticMarkup(<EventTitleEditor title="Rewind Rumble 2026" onSave={async () => ({ ok: true })} />);
    expect(view).toContain("Rewind Rumble 2026");
    expect(view).toContain('data-testid="gm-event-title-edit"');
    expect(view).not.toContain("gm-event-title-input");
    const editing = renderToStaticMarkup(<EventTitleEditor title="Rewind Rumble 2026" initialEditing onSave={async () => ({ ok: true })} />);
    expect(editing).toContain('data-testid="gm-event-title-input"');
    // A raw maxLength counts UTF-16 units and the untrimmed text: it would cut 61 emoji or " " + 120 letters.
    expect(editing).not.toMatch(/maxLength=/i);
    expect(editing).toContain('value="Rewind Rumble 2026"');
    expect(editing).toContain('data-testid="gm-event-title-save"');
    expect(editing).toContain('data-testid="gm-event-title-cancel"');
  });

  it("the length rule counts characters after trimming, like the server: 61 emoji and a padded 120 are fine", () => {
    const emoji = "🎉".repeat(61);
    expect(emoji.length).toBe(122);
    expect(eventTitleProblem(emoji)).toBeNull();
    expect(eventTitleProblem("🎉".repeat(MAX_EVENT_TITLE_CHARS))).toBeNull();
    expect(eventTitleProblem("🎉".repeat(MAX_EVENT_TITLE_CHARS + 1))).toMatch(/120/);
    expect(eventTitleProblem(` ${"a".repeat(MAX_EVENT_TITLE_CHARS)}`)).toBeNull();
  });

  it("Escape after save A, then save B: A landing late neither overwrites B's title nor closes B's editor", () => {
    const saves = createTitleSaves();
    const a = saves.start();
    saves.newEdit(); // Escape
    saves.newEdit(); // Edit again
    const b = saves.start();
    expect(saves.settle(a)).toEqual({ apply: false, close: false });
    expect(saves.settle(b)).toEqual({ apply: true, close: true });
    // A alone, then Escape: its title still shows (the server has it) but it closes nothing.
    const solo = createTitleSaves();
    const only = solo.start();
    solo.newEdit();
    expect(solo.settle(only)).toEqual({ apply: true, close: false });
    // Typing while a save is in flight keeps the editor open with the new text.
    const typing = createTitleSaves();
    const t = typing.start();
    typing.newEdit();
    expect(typing.settle(t).close).toBe(false);
  });
});
