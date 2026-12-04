import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { writeAuditionFixture } from "./process-sfx.fixture";

const AUDIO = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../../../scripts/process-sfx.mjs", import.meta.url));
/**
 * The full runs use synthetic stand-ins for every audition source (`process-sfx.fixture.ts`), so they run on any
 * checkout. Reproducing the shipped clips byte for byte needs Derek's real picks: that one lives in
 * `process-sfx.audition.ts`, run with `pnpm test:audition`, which fails when the audition folder is missing.
 */
let AUDITION = "";
beforeAll(() => {
  AUDITION = writeAuditionFixture(SCRIPT, mkdtempSync(join(tmpdir(), "rr-sfx-fixture-")));
});
afterAll(() => rmSync(AUDITION, { recursive: true, force: true }));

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

  it(
    "rolls the new MP3s back when the manifest cannot be swapped in (clips.ts locked)",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
      temps.push(tmp);
      const out = join(tmp, "audio");
      mkdirSync(join(out, "sfx"), { recursive: true });
      writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
      // A clips.ts that cannot be replaced: renaming a file over a non-empty folder fails on every OS
      // (EPERM on Windows, like a clips.ts an editor or the dev server holds open).
      mkdirSync(join(out, "clips.ts"));
      writeFileSync(join(out, "clips.ts", "held"), "old manifest");
      const before = readdirSync(out).sort();

      const run = spawnSync(process.execPath, [SCRIPT, AUDITION], {
        env: { ...process.env, SFX_AUDIO_DIR: out },
        encoding: "utf8",
        timeout: 300_000,
      });

      expect(run.status, run.stderr).toBe(1);
      // The processing itself succeeded; only the swap failed.
      expect(run.stdout).toMatch(/total 25 clips/);
      expect(readdirSync(join(out, "sfx"))).toEqual(["toot-keep.mp3"]);
      expect(readFileSync(join(out, "sfx", "toot-keep.mp3"), "utf8")).toBe("old clip");
      expect(readFileSync(join(out, "clips.ts", "held"), "utf8")).toBe("old manifest");
      // No staging or backup folders linger.
      expect(readdirSync(out).sort()).toEqual(before);
    },
    300_000,
  );

  it("exits 1 at once while another run holds the lock, leaving that run's lock and the outputs alone", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "audio");
    mkdirSync(join(out, "sfx"), { recursive: true });
    writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
    writeFileSync(join(out, "clips.ts"), "// old manifest\n");
    writeFileSync(join(out, ".process-sfx.lock"), "12345");
    const fake = snapshot(out);

    // A valid audition path would make a lock-ignoring run do real work; a missing one fails either way, so
    // only the message tells the lock was honoured first.
    const run = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
      env: { ...process.env, SFX_AUDIO_DIR: out },
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toMatch(/another process-sfx run/i);
    expect(run.stderr).toContain(join(out, ".process-sfx.lock"));
    expect(run.stderr).not.toMatch(/missing-source/);
    expect(snapshot(out)).toEqual(fake);
    expect(readFileSync(join(out, ".process-sfx.lock"), "utf8")).toBe("12345");
  });

  it("creates a fresh SFX_AUDIO_DIR before taking the lock (issue #64)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "new", "audio");

    // A missing audition folder: the run gets past the lock, then stops before any work.
    const run = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
      env: { ...process.env, SFX_AUDIO_DIR: out },
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).not.toMatch(/ENOENT/);
    expect(run.stderr).toMatch(/audition source\(s\) missing/);
    expect(statSync(out).isDirectory()).toBe(true);
    // The lock was taken and released.
    expect(readdirSync(out)).toEqual([]);
  });

  it("a lock it cannot delete on the way out is reported with how to remove it, and keeps the run's exit code (issue #64)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "audio");
    mkdirSync(out, { recursive: true });

    const run = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
      env: { ...process.env, SFX_AUDIO_DIR: out, SFX_FAULTS: "unlock" },
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toMatch(/audition source\(s\) missing/);
    const lock = join(out, ".process-sfx.lock");
    expect(existsSync(lock)).toBe(true);
    expect(run.stderr).toMatch(/could not delete the lock/i);
    expect(run.stderr).toContain(lock);
    expect(run.stderr).not.toMatch(/at .*process-sfx\.mjs/);
  });

  it("names a stale lock under a path with shell metacharacters as a plain literal line any shell can't mangle (PR #65)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const out = join(tmp, "audio-$rrReviewMix 'x'");
    mkdirSync(out, { recursive: true });

    const run = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
      env: { ...process.env, SFX_AUDIO_DIR: out, SFX_FAULTS: "unlock" },
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(run.status, run.stderr).toBe(1);
    const lock = join(out, ".process-sfx.lock");
    expect(existsSync(lock)).toBe(true);
    // The exact path on a line of its own: nothing for PowerShell or sh to expand or unquote.
    expect(run.stderr.split(/\r?\n/).map((l) => l.trim())).toContain(lock);
    // No shell command wrapping it in double quotes, where `$rrReviewMix` would expand.
    expect(run.stderr).not.toContain(`"${lock}"`);
  });

  it(
    "a stale lock after a successful swap is a warning with how to remove it, not a failure (issue #64)",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
      temps.push(tmp);
      const out = join(tmp, "audio");

      const run = spawnSync(process.execPath, [SCRIPT, AUDITION], {
        env: { ...process.env, SFX_AUDIO_DIR: out, SFX_FAULTS: "unlock" },
        encoding: "utf8",
        timeout: 300_000,
      });

      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/wrote 25 files/);
      const lock = join(out, ".process-sfx.lock");
      expect(existsSync(lock)).toBe(true);
      expect(run.stderr).toMatch(/warning/i);
      expect(run.stderr).toMatch(/could not delete the lock/i);
      expect(run.stderr).toContain(lock);
      expect(run.stderr).not.toMatch(/unchanged|failed/i);
      expect(readdirSync(join(out, "sfx"))).toHaveLength(25);
      expect(readdirSync(out).sort()).toEqual([".process-sfx.lock", "clips.ts", "sfx"]);

      // The next run is blocked by that lock until it is deleted, exactly as the warning says.
      const next = spawnSync(process.execPath, [SCRIPT, join(tmp, "missing-source")], {
        env: { ...process.env, SFX_AUDIO_DIR: out },
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(next.status).toBe(1);
      expect(next.stderr).toMatch(/another process-sfx run/i);
    },
    300_000,
  );

  it(
    "when the rollback itself fails, says loudly which folder holds the new clips and which the old, and how to restore",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
      temps.push(tmp);
      const out = join(tmp, "audio");
      mkdirSync(join(out, "sfx"), { recursive: true });
      writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
      // clips.ts cannot be replaced (see above), and then moving the new clips back out fails too.
      mkdirSync(join(out, "clips.ts"));
      writeFileSync(join(out, "clips.ts", "held"), "old manifest");

      const run = spawnSync(process.execPath, [SCRIPT, AUDITION], {
        env: { ...process.env, SFX_AUDIO_DIR: out, SFX_FAULTS: "rollback" },
        encoding: "utf8",
        timeout: 300_000,
      });

      expect(run.status, run.stderr).toBe(1);
      expect(run.stderr).toMatch(/ROLLBACK FAILED/);
      expect(run.stderr).not.toMatch(/unchanged/);
      const backup = readdirSync(out).find((f) => f.startsWith(".sfx-old-"));
      expect(backup).toBeDefined();
      const sfx = join(out, "sfx");
      // The message names each place, and each place holds what the message says.
      expect(run.stderr).toContain(`${sfx}: NEW clips`);
      expect(run.stderr).toContain(`${join(out, backup!)}: OLD clips`);
      expect(run.stderr).toContain(`rename ${join(out, backup!)} to ${sfx}`);
      expect(readdirSync(sfx)).toHaveLength(25);
      expect(readdirSync(join(out, backup!))).toEqual(["toot-keep.mp3"]);
      expect(readFileSync(join(out, "clips.ts", "held"), "utf8")).toBe("old manifest");
    },
    300_000,
  );

  it(
    "writes the shipped clip set and manifest layout, and a backup it cannot delete afterwards is a warning, not a failure",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
      temps.push(tmp);
      const out = join(tmp, "audio");
      mkdirSync(join(out, "sfx"), { recursive: true });
      writeFileSync(join(out, "sfx", "toot-keep.mp3"), "old clip");
      writeFileSync(join(out, "clips.ts"), "// old manifest\n");

      const run = spawnSync(process.execPath, [SCRIPT, AUDITION], {
        env: { ...process.env, SFX_AUDIO_DIR: out, SFX_FAULTS: "cleanup" },
        encoding: "utf8",
        timeout: 300_000,
      });

      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/wrote 25 files/);
      expect(run.stderr).toMatch(/warning/i);
      expect(run.stderr).not.toMatch(/unchanged|failed/i);
      const backup = readdirSync(out).find((f) => f.startsWith(".sfx-old-"));
      expect(backup).toBeDefined();
      expect(run.stderr).toContain(join(out, backup!));
      expect(readdirSync(join(out, backup!))).toEqual(["toot-keep.mp3"]);
      // The same file names as the shipped set, and the same manifest but for each clip's length (the stand-in
      // tones are not the real takes; process-sfx.audition.ts checks the real bytes). No lock or staging files linger.
      expect(readdirSync(join(out, "sfx")).sort()).toEqual(readdirSync(join(AUDIO, "sfx")).sort());
      // A Windows checkout may carry CRLF; the script writes LF like the repo.
      const manifest = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n").replace(/ms: \d+,/g, "ms: N,");
      expect(manifest(join(out, "clips.ts"))).toBe(manifest(join(AUDIO, "clips.ts")));
      expect(readdirSync(out).sort()).toEqual([backup!, "clips.ts", "sfx"].sort());
      expect(statSync(join(out, "sfx")).isDirectory()).toBe(true);
    },
    300_000,
  );
});
