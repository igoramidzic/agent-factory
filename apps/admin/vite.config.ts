import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Only builds the pages. The server in src/server hands them out, also while they are developed. */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src/web") } },
  // They come from the same machine, so one file is as good as many.
  build: { chunkSizeWarningLimit: 1000 },
});
