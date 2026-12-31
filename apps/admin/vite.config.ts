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
  build: {
    // Operators open it now and then, and the browser keeps the files. So a few big ones will do.
    chunkSizeWarningLimit: 1000,
    // The libraries change less often than the pages. Both load at the start, so that a page that
    // is open while the app is built again never asks for a file that is gone.
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: "libraries", test: /[\\/]node_modules[\\/]/ }] },
      },
    },
  },
});
