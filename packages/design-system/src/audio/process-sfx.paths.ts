/** Paths shared by the process-sfx suites (issue #75). Kept out of the suites so importing them registers no tests. */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
export const SFX_SCRIPT = resolve(REPO_ROOT, "scripts/process-sfx.mjs");
/** The script's data-only tables (`SOURCES`, `MAX_SEC`), safe to import. */
export const SFX_SOURCES_MODULE = resolve(REPO_ROOT, "scripts/process-sfx.sources.mjs");

/**
 * Where `pnpm test:audition` reads Derek's picks: `SFX_AUDITION_DIR` if set, else `content/local/sfx-audition`.
 * A relative path is taken from the repo root, where `pnpm test:audition` is run, not from vitest's cwd
 * (`packages/design-system`, which pnpm switches to).
 */
export function auditionDir(env: Record<string, string | undefined>): string {
  return resolve(REPO_ROOT, env.SFX_AUDITION_DIR || "content/local/sfx-audition");
}
