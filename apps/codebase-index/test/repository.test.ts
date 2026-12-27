import { describe, expect, it } from "vitest";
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

  it("add no words from lines that could hold a credential", () => {
    const { words } = analyse({
      "app.yml": "limits:\n  ceiling: 5\n  password: correcthorsebattery\n",
      "Limits.java": `class Limits { // ceiling\n  String apiKey = "correcthorsebattery";\n}`,
    });
    expect(words).toContain("ceiling");
    expect(words.join(" ")).not.toContain("correcthorse");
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
