import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The parade's fold check has to run after every commit, not only when its own answers change: when the GM turns on
 * auto-advance mid-reveal the countdown takes room from the panel, and a 720p reveal clips write-ins unless the
 * layout effect measures again. A dependency list on that effect skips exactly that re-measure.
 */
describe("write-in parade fit", () => {
  it("re-measures the fold on every commit (its layout effect has no dependency list)", () => {
    const src = readFileSync(new URL("./HotSeatTvStage.tsx", import.meta.url), "utf8");
    const file = ts.createSourceFile("HotSeatTvStage.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const hook = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "useParadeRoom");
    expect(hook, "useParadeRoom").toBeDefined();
    const effects: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useLayoutEffect") effects.push(node);
      ts.forEachChild(node, visit);
    };
    visit(hook!);
    expect(effects).toHaveLength(1);
    expect(effects[0].getText(file)).toContain("paradeFoldPx");
    expect(effects[0].arguments).toHaveLength(1);
  });
});
