import { describe, expect, it } from "vitest";
import { spokenFiles } from "../src/pipeline/spoken-files";

const files = spokenFiles([
  "db/migration.sql",
  "package.json",
  "apps/api/package.json",
  "apps/web/src/components/composer-dock.tsx",
  "apps/web/src/hooks/use-draft.ts",
  "apps/web/src/index.ts",
  "packages/core/src/index.ts",
  "apps/web/vite.config.ts",
  ".env.local.example",
  "docs/Design notes.md",
  "README.md",
]);

describe("near", () => {
  it.each([
    ["In migration dot sequel I want a new thing", "db/migration.sql"],
    ["look at the migrations file", "db/migration.sql"],
    ["rename the composer dock component", "apps/web/src/components/composer-dock.tsx"],
    ["In composer-doc.tsx, add a thing", "apps/web/src/components/composer-dock.tsx"],
    ["open used draft dot TS", "apps/web/src/hooks/use-draft.ts"],
    ["update dot env dot local", ".env.local.example"],
    ["the design notes are old", "docs/Design notes.md"],
  ])("offers the file that %j may name", (text, path) => {
    expect(files.near(text)).toContain(path);
  });

  it("offers nothing for ordinary words", () => {
    expect(files.near("Please make the button blue by Tuesday")).toEqual([]);
    expect(files.near("")).toEqual([]);
  });

  it("matches whole words only", () => {
    expect(files.near("the immigration dottiness")).toEqual([]);
  });

  it("keeps the offer short, with the longest names first", () => {
    const many = spokenFiles([
      ...Array.from({ length: 60 }, (_, i) => `src/${i}/test.${i}`),
      "src/test-runner.ts",
    ]);
    const near = many.near("the test runner");
    expect(near[0]).toBe("src/test-runner.ts");
    expect(near.length).toBeLessThanOrEqual(31);
    const same = spokenFiles(Array.from({ length: 20 }, (_, i) => `src/${i}/route.ts`));
    expect(same.near("the route")).toHaveLength(4);
  });
});

describe("link", () => {
  it.each([
    ["In migration.sql I want a new thing", 'In @"db/migration.sql" I want a new thing'],
    ["Fix Composer-Dock.TSX.", 'Fix @"apps/web/src/components/composer-dock.tsx".'],
    ["See `vite.config.ts`, please", 'See @"apps/web/vite.config.ts", please'],
    ["Copy .env.local.example", 'Copy @".env.local.example"'],
    ["Not core/src/index.ts!", 'Not @"packages/core/src/index.ts"!'],
    ["./README.md", '@"README.md"'],
  ])("mentions the one file that %j names", (text, linked) => {
    expect(files.link(text)).toBe(linked);
  });

  it.each([
    ["a name that several files have", "Open index.ts and package.json"],
    ["a file that is not there", "Create routes.ts"],
    ["a name without its ending", "Open the readme"],
    ["a mention that is there already", 'Open @"db/migration.sql"'],
    ["an address", "Go to example.com/migration.sql"],
    ["ordinary text", "It costs 3.50 e.g. today."],
  ])("leaves %s alone", (_, text) => {
    expect(files.link(text)).toBe(text);
  });
});
