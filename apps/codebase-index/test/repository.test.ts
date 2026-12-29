import { describe, expect, it } from "vitest";
import { createFinds, type SourceFile } from "../src/analysis/finds";
import { isTest } from "../src/analysis/languages";
import { choosePaths, isRead } from "../src/analysis/repository";
import { analyse } from "./analyse";

describe("the files of a repository", () => {
  it("are taken with code first and tests last, without what others have written", () => {
    expect(
      choosePaths([
        "logo.png",
        "src/test/java/LimitsTest.java",
        "README.md",
        "deploy/values.yaml",
        "src/main/java/Limits.java",
        "node_modules/left-pad/index.js",
        "app.ts",
      ]),
    ).toEqual([
      "app.ts",
      "src/main/java/Limits.java",
      "deploy/values.yaml",
      "README.md",
      "logo.png",
      "src/test/java/LimitsTest.java",
    ]);
    const many = Array.from({ length: 12_000 }, (_, n) => `data/${n}.csv`);
    const chosen = choosePaths([...many, "src/deep/down/Limits.java"]);
    expect([chosen.length, chosen[0]]).toEqual([10_000, "src/deep/down/Limits.java"]);
  });

  it("are opened only where their text says something", () => {
    const opened = ["Limits.java", "pom.xml", "Dockerfile", "docs/a.md", "CODEOWNERS", "go.mod"];
    opened.push("limits.gemspec", "requirements.in", "Pipfile");
    const known = [
      "logo.png",
      "pnpm-lock.yaml",
      "app.min.js",
      "dist/app.js",
      "style.css",
      "LICENSE",
    ];
    expect(opened.filter(isRead)).toEqual(opened);
    expect(known.filter(isRead)).toEqual([]);
  });

  it("are known by their name alone when nobody has written what is in them", () => {
    const { files } = analyse({
      "src/Limits.java": "class Limits {\r\n  void check() {}\r\n}",
      "src/Data.java": `class Data { String x = "${"ab ".repeat(2000)}"; }`,
      "src/Binary.java": "class Binary { \0 }",
    });
    expect(files.get("src/Limits.java")).toMatchObject({
      names: ["Limits", "check"],
      lines: [1, 2],
    });
    for (const path of ["src/Data.java", "src/Binary.java"])
      expect(files.get(path)).toMatchObject({ names: [], words: [] });
  });

  it("are read around a picture or a certificate that somebody has put into one line", () => {
    const { files, found } = analyse({
      "src/Limits.java": [
        "class Limits {",
        ...Array.from({ length: 200 }, (_, index) => `  int limit${index} = ${index};`),
        `  String logo = "${"iVBOR".repeat(30_000)}";`,
        `  void check() { restTemplate.get("/accounts/v1/holds"); }`,
        "}",
      ].join("\n"),
    });
    expect(files.get("src/Limits.java")).toMatchObject({
      names: ["Limits", "check"],
      lines: [1, 203],
    });
    expect(files.get("src/Limits.java")!.words.join(" ")).not.toContain("ivbor");
    expect(found).toEqual(["uses endpoint /accounts/v1/holds at src/Limits.java:203"]);
  });

  it("count for less in tests, which name what they imitate", () => {
    const code = `class Limits { String topic = "payments.created"; } // the ceiling`;
    const { files, found, facts } = analyse({
      "src/main/Limits.java": code,
      "src/test/LimitsTest.java": `class LimitsTest { void a() { restTemplate.get("/accounts/v1/holds"); } } // imitated`,
    });
    expect(files.get("src/main/Limits.java")!.weight).toBe(1);
    expect(files.get("src/main/Limits.java")!.words).toContain("ceiling");
    expect(files.get("src/test/LimitsTest.java")).toMatchObject({ weight: 0.5, words: [] });
    expect(files.get("src/test/LimitsTest.java")!.names).toContain("LimitsTest");
    expect(found).toEqual([]);
    expect(facts).toMatchObject({ files: 2, languages: ["Java"] });
  });

  it("are tests in every folder that build tools have for them, and stand-ins by their name", () => {
    for (const path of [
      "src/test/java/Limits.java",
      "src/functionalTest/java/Limits.java",
      "src/integrationTest/java/Limits.java",
      "api/src/e2eTest/actions/limits.ts",
      "src/contractTests/java/Limits.java",
      "src/testInt/java/Limits.java",
      "src/testintegration/java/Limits.java",
      "src/inttest/java/Limits.java",
      "src/testutils/limits.ts",
      "playwright/helpers/limits.ts",
      "server/controllers/login-stub.ts",
      "src/bank/client.fake.ts",
    ])
      expect(isTest(path), path).toBe(true);
    // These only have the word in them.
    for (const path of [
      "src/attestation/Limits.java",
      "src/latest/limits.ts",
      "src/contest/limits.ts",
      "src/testimonials/list.ts",
      "src/main/java/LimitsService.java",
      "src/stubborn.ts",
    ])
      expect(isTest(path), path).toBe(false);
  });

  it("add no words from lines that could hold a credential", () => {
    const { words } = analyse({
      "app.yml": "limits:\n  ceiling: 5\n  password: correcthorsebattery\n",
      "Limits.java": `class Limits { // ceiling\n  String apiKey = "correcthorsebattery";\n}`,
    });
    expect(words).toContain("ceiling");
    expect(words.join(" ")).not.toContain("correcthorse");
  });

  it("do not grow without end when their settings refer to each other", () => {
    const finds = createFinds();
    const file = { path: "src/Limits.java" } as SourceFile;
    for (let level = 0; level < 4; level++)
      finds.setting("level" + level, `\${level${level + 1}}`.repeat(25), true);
    finds.setting("level4", "limits", true);
    finds.setting("limits.url", "http://${limits.host}/v1", true);
    finds.setting("limits.host", "payment-limits", true);
    const settled: string[] = [];
    finds.settled(file, "${level0}", (text) => settled.push(text));
    finds.settled(file, "${limits.url}/check", (text) => settled.push(text));
    finds.finish();
    // All of it would be more than two million characters.
    expect(settled[0]!.length).toBeLessThan(100_000);
    expect(settled[1]).toBe("http://payment-limits/v1/check");
  });

  it.each([
    ["db/load.sql", "merge"],
    ["db/load.sql", "with recent"],
    ["src/Limits.java", "kafkaTemplate.send"],
    ["src/Limits.java", "new ProducerRecord"],
    ["src/limits.ts", "app.get"],
    ["build.gradle", "id"],
    ["build.gradle", "sourceCompatibility"],
  ])("are read in no time when %s has a long comment after %s", (path, start) => {
    const started = performance.now();
    analyse({ [path]: `${start} /*\n${"* It was not always so.\n".repeat(2500)}*/;` });
    // It takes some milliseconds, and took seconds.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("are read without end or crash, whatever is in them", () => {
    const odd = [
      "((((((((",
      '"""',
      "/* never closed",
      "@GetMapping(",
      "${${${",
      "<a><b><c>",
      "[[[{",
    ];
    for (const path of ["A.java", "a.ts", "a.py", "a.yaml", "a.json", "pom.xml", "a.sql", "a.tf"])
      for (const text of [...odd, odd.join("\n").repeat(200)])
        expect(() => analyse({ [path]: text })).not.toThrow();
  });
});
