/**
 * Opt-in suite (issue #75): reproduces the shipped SFX from Derek's real auditioned picks, which are
 * gitignored and live only on his machine. The default `vitest run` does not collect this file (no
 * `.test.` in its name); run it with `pnpm test:audition` from the repo root. With no audition folder
 * (`content/local/sfx-audition`, or `SFX_AUDITION_DIR`; a relative path is taken from the repo root) it
 * FAILS rather than skips, so a green run always means the bytes were compared.
 *
 * Everything else about a full run (rollback, lock, cleanup warnings) is covered on every checkout by
 * `process-sfx.test.ts` with synthetic stand-in sources.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { auditionDir, SFX_SCRIPT as SCRIPT } from "./process-sfx.paths";

const AUDIO = fileURLToPath(new URL(".", import.meta.url));
const AUDITION = auditionDir(process.env);
const ASKED = process.env.SFX_AUDITION_DIR ? `SFX_AUDITION_DIR=${process.env.SFX_AUDITION_DIR}, read from the repo root` : "the default";

describe("scripts/process-sfx.mjs on the real audition picks", () => {
  const temps: string[] = [];
  afterEach(() => temps.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it(
    "reproduces the shipped MP3s and clips.ts byte for byte, and a backup it cannot delete afterwards is a warning, not a failure",
    () => {
      expect(existsSync(AUDITION), `audition folder missing: ${AUDITION} (${ASKED}; set SFX_AUDITION_DIR to the folder with Derek's picks)`).toBe(true);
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
      // The new set is the shipped set, byte for byte; no lock or staging files linger.
      const shipped = readdirSync(join(AUDIO, "sfx")).sort();
      expect(readdirSync(join(out, "sfx")).sort()).toEqual(shipped);
      for (const f of shipped) expect(readFileSync(join(out, "sfx", f)).equals(readFileSync(join(AUDIO, "sfx", f))), f).toBe(true);
      // clips.ts as committed (a Windows checkout may carry CRLF; the script writes LF like the repo).
      const lf = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
      expect(lf(join(out, "clips.ts"))).toBe(lf(join(AUDIO, "clips.ts")));
      expect(readdirSync(out).sort()).toEqual([backup!, "clips.ts", "sfx"].sort());
      expect(statSync(join(out, "sfx")).isDirectory()).toBe(true);
    },
    300_000,
  );
});
