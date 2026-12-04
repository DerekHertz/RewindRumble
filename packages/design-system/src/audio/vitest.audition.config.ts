import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** `pnpm test:audition`: only the opt-in suite that needs Derek's real SFX picks (see process-sfx.audition.ts). */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: { include: ["process-sfx.audition.ts"] },
});
