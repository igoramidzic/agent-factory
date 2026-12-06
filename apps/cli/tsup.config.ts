import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts"],
  format: "esm",
  target: "node22",
  clean: true,
  splitting: false,
  // One file with nothing to install, so `npx` starts at once. Workspace packages
  // ship TypeScript source and are compiled in; so is everything they depend on.
  noExternal: [/.*/],
  // CommonJS dependencies in the bundle expect `require`.
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  // The service a published build talks to by default. Unset: the local API.
  define: {
    __AF_DEFAULT_API_URL__: JSON.stringify(process.env.AF_DEFAULT_API_URL ?? ""),
  },
});
