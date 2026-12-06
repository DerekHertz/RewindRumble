import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TAP } from "../tokens";
import type { ArcadeSize } from "../util";
import { ArcadeButton } from "./ArcadeButton";

const css = readFileSync(new URL("../components.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
}

function decl(body: string, prop: string): string | undefined {
  return body
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${prop}:`))
    ?.slice(prop.length + 1)
    .trim();
}

function px(value: string | undefined): number {
  const m = /^(\d+(?:\.\d+)?)px$/.exec(value ?? "");
  expect(m, `px value, got ${value}`).not.toBeNull();
  return Number(m![1]);
}

function faceHeight(size: ArcadeSize): number {
  const sized = size === "md" ? undefined : decl(rule(`.rr-btn[data-size="${size}"]`), "--_h");
  return px(sized ?? decl(rule(".rr-btn"), "--_h"));
}

const FLOORS: [ArcadeSize, number][] = [
  ["sm", TAP.min],
  ["md", TAP.min],
  ["lg", TAP.primary],
  ["xl", TAP.primary],
];

describe("ArcadeButton tap faces", () => {
  it("keeps the tap floors at 56 px minimum and 72 px for primary choices", () => {
    expect(TAP.min).toBe(56);
    expect(TAP.primary).toBe(72);
  });

  it("sizes the face alone by --_h, with the lip drawn outside it", () => {
    expect(decl(rule(".rr-btn__face"), "min-height")).toBe("var(--_h)");
    expect(decl(rule(".rr-btn"), "padding")).toBe("0 0 var(--_lip)");
    expect(decl(rule(".rr-btn__lip"), "position")).toBe("absolute");
  });

  it.each(FLOORS)("a %s face is at least %i px tall, not counting the lip", (size, floor) => {
    const html = renderToStaticMarkup(<ArcadeButton size={size}>Go</ArcadeButton>);
    expect(html).toContain(`data-size="${size}"`);
    expect(html).toContain('class="rr-btn__face"');
    expect(faceHeight(size)).toBeGreaterThanOrEqual(floor);
  });
});
