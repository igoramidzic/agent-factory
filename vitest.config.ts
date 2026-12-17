import { defineConfig } from "vitest/config";

/** Every workspace package's tests in one run, with one coverage report. */
export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    coverage: {
      provider: "v8",
      // Include unimported source files so new code can't disappear from the denominator.
      include: ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.ts"],
      reporter: ["text-summary", "json-summary", "html", "cobertura", "lcov"],
      thresholds: {
        lines: 85,
        statements: 85,
        functions: 85,
        branches: 80,
        // Keep the pipeline and persistence guarantees visible as the UI grows.
        "packages/core/src/**": { lines: 90, branches: 80 },
        "packages/db/src/**": { lines: 88, branches: 80 },
      },
    },
  },
});
