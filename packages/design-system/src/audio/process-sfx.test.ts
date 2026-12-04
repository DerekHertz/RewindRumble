import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SFX_CLIPS, SFX_SOURCES } from "./clips";
import { type AuditionFixture, checkStandIn, importScriptTables, makeAuditionFixture, type StandInClaim } from "./process-sfx.fixture";
import { auditionDir, REPO_ROOT, SFX_SCRIPT as SCRIPT } from "./process-sfx.paths";

const AUDIO = fileURLToPath(new URL(".", import.meta.url));
const TABLES = await importScriptTables();
/**
 * The full runs use synthetic stand-ins for every audition source (`process-sfx.fixture.ts`), so they run on any
 * checkout. Reproducing the shipped clips byte for byte needs Derek's real picks: that one lives in
 * `process-sfx.audition.ts`, run with `pnpm test:audition`, which fails when the audition folder is missing.
 */
let FIXTURE: AuditionFixture | undefined;
let AUDITION = "";
beforeAll(async () => {
  FIXTURE = await makeAuditionFixture(TABLES);
  AUDITION = FIXTURE.dir;
});
afterAll(() => {
  if (FIXTURE) rmSync(FIXTURE.dir, { recursive: true, force: true });
});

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
    for (const { file } of TABLES.sources) {
      mkdirSync(join(src, file, ".."), { recursive: true });
      writeFileSync(join(src, file), "not audio");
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

/** Sample rate and channel count from the first MPEG audio frame header (after any ID3v2 tag). */
function mp3Format(bytes: Buffer): { sampleRate: number; channels: number } {
  let i = bytes.subarray(0, 3).toString("latin1") === "ID3" ? 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!) : 0;
  while (i < bytes.length - 4 && !(bytes[i] === 0xff && (bytes[i + 1]! & 0xe0) === 0xe0)) i++;
  const version = (bytes[i + 1]! >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const base = [44_100, 48_000, 32_000][(bytes[i + 2]! >> 2) & 3]!;
  return { sampleRate: version === 3 ? base : version === 2 ? base / 2 : base / 4, channels: ((bytes[i + 3]! >> 6) & 3) === 3 ? 1 : 2 };
}

describe("scripts/process-sfx.mjs on the stand-ins, clip by clip", () => {
  const temps: string[] = [];
  /** The script's output for the stand-ins, and for their untagged twin (the same audio with no ID3 tags). */
  let tagged = "";
  let untagged = "";
  const runScript = (audition: string, out: string) => {
    const run = spawnSync(process.execPath, [SCRIPT, audition], { env: { ...process.env, SFX_AUDIO_DIR: out }, encoding: "utf8", timeout: 300_000 });
    expect(run.status, run.stderr).toBe(0);
  };
  beforeAll(async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rr-process-sfx-"));
    temps.push(tmp);
    const twin = await makeAuditionFixture(TABLES, { parent: tmp, tags: false });
    tagged = join(tmp, "tagged");
    untagged = join(tmp, "untagged");
    runScript(AUDITION, tagged);
    runScript(twin.dir, untagged);
  }, 300_000);
  afterAll(() => temps.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("cuts each clip to its burst, caps the last clip of every kind at that kind's max, and keeps stereo Vorbis stereo and 48 kHz tagged MP3s at 48 kHz", () => {
    const plan = FIXTURE!.clips;
    // The stand-ins exercise every step (each one checked on decode when the fixture is made): some clips run past
    // their cap, one source is stereo Vorbis, some MP3s are 48 kHz with ID3 tags.
    expect(plan.filter((c) => c.seconds > c.capSec).map((c) => c.kind).sort()).toEqual(Object.keys(TABLES.maxSec).sort());
    expect(FIXTURE!.standIns.some((s) => s.file.endsWith(".ogg") && s.channels === 2)).toBe(true);
    expect(FIXTURE!.standIns.some((s) => s.file.endsWith(".mp3") && s.tagged && s.sampleRate === 48_000)).toBe(true);

    const ms = new Map([...readFileSync(join(tagged, "clips.ts"), "utf8").matchAll(/\{ id: "([^"]+)", source: "[^"]+", ms: (\d+),/g)].map(([, id, n]) => [id!, Number(n)]));
    expect([...ms.keys()].sort()).toEqual(plan.map((c) => c.id).sort());
    const got = plan.map((c) => ({ id: c.id, ms: ms.get(c.id), ...mp3Format(readFileSync(join(tagged, "sfx", `${c.id}.mp3`))) }));
    for (const [i, c] of plan.entries()) {
      // A clip runs from its burst's onset to its end plus the splitter's tail and the encoder's padding (~40-110 ms),
      // or stops at its kind's cap.
      const want = Math.min(c.seconds, c.capSec) * 1000;
      const why = `${c.id}: ${c.seconds}s burst, ${c.capSec}s cap`;
      expect(got[i]!.ms, why).toBeGreaterThanOrEqual(want);
      expect(got[i]!.ms, why).toBeLessThanOrEqual(want + 120);
      expect(got[i]!.sampleRate, c.id).toBe(c.sampleRate);
      // A stereo source stays stereo. (A mono MP3 comes back from mpg123 as two equal channels, so only stereo is pinned.)
      if (c.channels === 2) expect(got[i]!.channels, c.id).toBe(2);
    }
  });

  it("processes a tagged MP3 exactly like the same audio untagged: the ID3 tags change no output byte", () => {
    const files = readdirSync(join(tagged, "sfx")).sort();
    expect(files).toHaveLength(25);
    expect(readdirSync(join(untagged, "sfx")).sort()).toEqual(files);
    for (const f of files) expect(readFileSync(join(tagged, "sfx", f)).equals(readFileSync(join(untagged, "sfx", f))), f).toBe(true);
    expect(readFileSync(join(tagged, "clips.ts"), "utf8")).toBe(readFileSync(join(untagged, "clips.ts"), "utf8"));
  });
});

describe("the script's tables (scripts/process-sfx.sources.mjs)", () => {
  it("lists every pick the generated manifest credits, and the 25 clips it ships", () => {
    expect(TABLES.sources.map((s) => s.id)).toEqual(Object.keys(SFX_SOURCES));
    const clips = TABLES.sources.reduce((n, s) => n + (s.takes?.length ?? 1), 0);
    expect(clips).toBe(25);
    expect(clips).toBe(Object.values(SFX_CLIPS).flat().length);
    expect(Object.keys(TABLES.maxSec).sort()).toEqual(Object.keys(SFX_CLIPS).sort());
  });
});

describe("checkStandIn (each stand-in is what it claims before a test uses it)", () => {
  const standIn = (pick: (s: StandInClaim) => boolean) => {
    const claim = FIXTURE!.standIns.find(pick);
    expect(claim).toBeDefined();
    return { claim: claim!, bytes: readFileSync(join(FIXTURE!.dir, claim!.file)) };
  };

  it("rejects a tagged MP3 whose ID3 tags were stripped", async () => {
    const { claim, bytes } = standIn((s) => s.tagged);
    const id3v2 = 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!);
    const stripped = bytes.subarray(id3v2, bytes.length - 128);
    // The same MPEG frames still pass as an untagged MP3; only the claimed tags are gone.
    await expect(checkStandIn(stripped, { ...claim, tagged: false })).resolves.toBeUndefined();
    await expect(checkStandIn(stripped, claim)).rejects.toThrow(/ID3v2 tag missing; ID3v1 tag missing/);
  });

  it("rejects a stand-in that decodes at another sample rate or channel count than it claims", async () => {
    const mp3 = standIn((s) => s.tagged && s.sampleRate === 48_000);
    await expect(checkStandIn(mp3.bytes, { ...mp3.claim, sampleRate: 44_100 })).rejects.toThrow(/decodes at 48000 Hz, not 44100 Hz/);
    const ogg = standIn((s) => s.file.endsWith(".ogg"));
    await expect(checkStandIn(ogg.bytes, { ...ogg.claim, channels: 1 })).rejects.toThrow(/decodes as 2 channel\(s\), not 1/);
  });

  it("rejects an over-cap stand-in whose longest burst does not run past the cap", async () => {
    const { claim, bytes } = standIn((s) => s.pastCapSec !== undefined);
    await expect(checkStandIn(bytes, { ...claim, pastCapSec: claim.pastCapSec! + 1 })).rejects.toThrow(/does not run past/);
  });
});

describe("makeAuditionFixture", () => {
  it("leaves nothing behind when a stand-in cannot be written (PR #77 review: a .flac pick leaked 11 files)", async () => {
    const parent = mkdtempSync(join(tmpdir(), "rr-sfx-parent-"));
    try {
      const last = TABLES.sources.at(-1)!;
      const tables = { ...TABLES, sources: [...TABLES.sources.slice(0, -1), { ...last, file: last.file.replace(/\.\w+$/, ".flac") }] };
      await expect(makeAuditionFixture(tables, { parent })).rejects.toThrow(/\.flac/);
      expect(readdirSync(parent)).toEqual([]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("auditionDir (where pnpm test:audition looks for the picks)", () => {
  it("finds a folder named relative to the repo root, whatever vitest's cwd, and the same folder by absolute path", () => {
    const dir = mkdtempSync(join(tmpdir(), "rr-audition-dir-"));
    try {
      const rel = relative(REPO_ROOT, dir);
      expect(isAbsolute(rel)).toBe(false);
      // vitest runs from packages/design-system, so a cwd-relative lookup would miss it.
      expect(resolve(rel)).not.toBe(resolve(dir));
      expect(auditionDir({ SFX_AUDITION_DIR: rel })).toBe(resolve(dir));
      expect(existsSync(auditionDir({ SFX_AUDITION_DIR: rel }))).toBe(true);
      expect(auditionDir({ SFX_AUDITION_DIR: dir })).toBe(resolve(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("defaults to content/local/sfx-audition under the repo root", () => {
    expect(auditionDir({})).toBe(join(REPO_ROOT, "content", "local", "sfx-audition"));
  });
});
