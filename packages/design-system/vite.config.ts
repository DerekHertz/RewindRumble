import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Standalone gallery for the design system: `pnpm --filter @rewind-rumble/design-system dev`
export default defineConfig({
  plugins: [react()],
  base: "./",
  server: { port: 5174, host: true },
});
