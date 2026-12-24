import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API is reached through this server, as it is through the
// API itself once deployed: the browser only ever talks to its own origin.
const api = process.env.AF_API_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  // Relative, so one build works under any path: the page's <base> says which.
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    proxy: {
      "/v1": { target: api, changeOrigin: true, ws: true },
      "/health": { target: api, changeOrigin: true },
    },
  },
});
