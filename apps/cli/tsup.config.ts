import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts"],
  format: "esm",
  target: "node22",
  clean: true,
  splitting: false,
  // Workspace packages ship TypeScript source, so they are compiled into the bundle.
  noExternal: [/^@af\//],
  // Their CommonJS dependencies end up in the bundle too and expect `require`.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});
