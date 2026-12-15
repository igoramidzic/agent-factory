import { defineConfig } from "vitest/config";

/** Every workspace package's tests in one run, with one coverage report. */
export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    coverage: {
      provider: "v8",
      include: ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.ts"],
      // html to read, cobertura for GitLab's merge request view, lcov for other tools.
      reporter: ["text-summary", "html", "cobertura", "lcov"],
      // A floor, a little under what there is: raise it as coverage grows. Without a
      // database a third of the tests are skipped, so it would mean nothing then.
      ...(process.env.TEST_DATABASE_URL && {
        thresholds: { statements: 68, branches: 56, functions: 62, lines: 69 },
      }),
    },
  },
});
