import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // three.js lives in lazily-loaded chunks (~240 kB gzip), and the /tv LobbyScene chunk also inlines
    // Rapier's physics WASM (~850 kB gzip total) so the lobby works fully offline; both are expected.
    chunkSizeWarningLimit: 2500,
  },
  server: {
    port: 5173,
    proxy: {
      "/api/submit": {
        target: "http://127.0.0.1:3002",
        changeOrigin: false,
      },
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: false,
      },
      // Phase 2 live room sockets (GM port only).
      "/ws": {
        target: "ws://127.0.0.1:3001",
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
