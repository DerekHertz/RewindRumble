import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // three.js lives in its own lazily-loaded Toy3D chunk (~240 kB gzip); that's expected.
    chunkSizeWarningLimit: 1000,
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
    },
  },
});
