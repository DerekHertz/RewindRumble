import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const AUDIO = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../../../scripts/process-sfx.mjs", import.meta.url));

/** Hash of every file in `dir` (name + bytes), plus its clips.ts, so any delete or rewrite shows. */
function snapshot(dir: string) {
  const h = createHash("sha256");
  for (const f of readdirSync(join(dir, "sfx")).sort()) h.update(f).update(readFileSync(join(dir, "sfx", f)));
  h.update(readFileSync(join(dir, "clips.ts")));
  return { hash: h.digest("hex"), entries: readdirSync(dir).sort() };
}

describe("scripts/process-sfx.mjs", () => {
  const temps: string[] = [];
  afterEach(() => temps.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("exits 1 on a missing audition folder without touching the shipped clips or the manifest", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "audio");
    mkdirSync(join(out, "sfx"), { recursive: true });
    writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
    writeFileSync(join(out, "clips.ts"), "// old manifest\n");
    const fake = snapshot(out);
    const real = snapshot(AUDIO);

    const run = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
      env: { ...process.env, SFX_AUDIO_DIR: out },
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toMatch(/missing-source/);
    expect(snapshot(out)).toEqual(fake);
    expect(snapshot(AUDIO)).toEqual(real);
  });

  it("exits 1 when a source fails mid-run, leaving no staging files and the old outputs in place", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "audio");
    mkdirSync(join(out, "sfx"), { recursive: true });
    writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
    writeFileSync(join(out, "clips.ts"), "// old manifest\n");
    const fake = snapshot(out);
    // Every source path exists (so validation passes) but holds junk that cannot decode.
    const src = join(tmp, "audition");
    const script = readFileSync(SCRIPT, "utf8");
    for (const [, file] of script.matchAll(/file: "([^"]+)"/g)) {
      mkdirSync(join(src, file!, ".."), { recursive: true });
      writeFileSync(join(src, file!), "not audio");
    }

    const run = spawnSync(process.execPath, [SCRIPT, src], {
      env: { ...process.env, SFX_AUDIO_DIR: out },
      encoding: "utf8",
      timeout: 120_000,
    });

    expect(run.status, run.stderr).toBe(1);
    expect(snapshot(out)).toEqual(fake);
  });
});
