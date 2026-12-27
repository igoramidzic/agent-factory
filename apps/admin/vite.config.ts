import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Only builds the pages. A server hands them out: the one in src/server, or that of the chats. */
export default defineConfig({
  // Relative, so one build works under any path: the page's <base> says which.
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src/web") } },
  // Operators open it now and then, and the browser keeps the file. So one is as good as many.
  build: { chunkSizeWarningLimit: 1000 },
});
