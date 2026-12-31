import { describe, expect, it } from "vitest";
import type { Contender, Report } from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import { versionNames } from "../src/web/lib/instructions";
import * as words from "../src/web/lib/report";
import type { ReportPart } from "../src/web/lib/report";
import {
  group,
  HAIKU,
  judgeResult,
  OPUS,
  report,
  reported,
  result,
  share,
  size,
  SONNET,
  versions,
} from "./evaluation-answers";

type Data = Json<Report>;
type Check = Data["release"]["checks"][number];

const nameOf = versionNames(versions);
const documentOf = (report: Data) => words.documentOf(report, nameOf);

const { release, choice, missed, judge } = report();
const released = (more: Partial<Data["release"]>, rest: Partial<Data> = {}) =>
  documentOf(report({ release: { ...release, ...more }, ...rest })).decisions[0]!;
const chosen = (more: Partial<Data["choice"]>, rest: Partial<Data> = {}) =>
  documentOf(report({ choice: { ...choice, ...more }, ...rest })).decisions[1]!;
const check = (of: Partial<Check> & Pick<Check, "measure">): Check => ({
  ...release.checks.find(({ measure }) => measure === of.measure)!,
  ...of,
});

/** All that a section says, a line for each sentence, list item and row. */
const linesOf = (parts: ReportPart[]) =>
  parts.flatMap((part) => {
    if ("text" in part) return [part.text];
    if ("list" in part) return part.list;
    const { columns, rows } = part.table;
    return [
      columns.map(({ label }) => label),
      ...rows.map((cells) => cells.map((cell) => (typeof cell === "string" ? cell : cell.text))),
    ].map((cells) => cells.join(" | "));
  });
const sectionsOf = ({ summary, details }: ReturnType<typeof documentOf>) => [
  ...summary,
  ...details.flatMap(({ sections }) => sections),
];
const section = (title: string, more: Partial<Data> = {}) => {
  return linesOf(sectionsOf(documentOf(report(more))).find((one) => one.title === title)!.parts);
};

describe("whether a version can be released", () => {
  it("is yes, with what that was measured on", () => {
    expect(released({})).toEqual({
      question: "Can this version be released?",
      answer: "Ready",
      tone: "good",
      text: [
        "It reaches every target.",
        "Compared with the instructions of 20 Dec 2026, on 10 pull requests that both reviewed with Claude Sonnet 5.6.",
      ],
    });
  });

  it("is no, with every target that it misses", () => {
    const lost = [{ caseId: "shop/a", bug: missed[0]!.bug, tries: 3, sure: true }];
    const { answer, text } = released({
      verdict: "not_ready",
      lost: [...lost, ...lost, { ...lost[0]!, sure: false }],
      checks: [
        check({ measure: "bugs", next: 71, state: "missed" }),
        check({ measure: "falseAlarms", next: 5, state: "missed" }),
        check({ measure: "failed", next: 6.7, state: "missed" }),
        check({ measure: "tokens", next: 60_000, state: "missed" }),
      ],
    });
    expect(answer).toBe("Not ready");
    expect(text).toEqual([
      "It never found 2 serious bugs that the current version finds every time.",
      "It finds fewer bugs: 71%, and the current version 89%.",
      "It raises more false alarms: 5 in 10 reviews, and the current version 2.4.",
      "More of its reviews fail than should: 6.7%, and the target is 2%.",
      "It uses more tokens: 60K for a review, and the current version 31K. The target is 34.1K.",
      expect.stringMatching(/^Compared with the instructions of 20 Dec/),
    ]);
  });

  it("is open where it can be chance, with what would settle it", () => {
    const close = {
      verdict: "close" as const,
      checks: [check({ measure: "bugs", next: 86.7, state: "close" })],
    };
    const after = (next: number, current: number) => {
      const { answer, text } = released(close, {
        next: reported({ repeats: next }),
        current: reported({
          instructions: { reviewer: ["r1"], judge: ["j1"] },
          repeats: current,
        }),
      });
      expect(answer).toBe("Too close to tell");
      expect(text[0]).toBe("It finds fewer bugs: 87%, and the current version 89%.");
      return text.at(-1);
    };
    expect(after(1, 3)).toMatch(/three tries for each pull request\. Here each got one try\.$/);
    expect(after(3, 2)).toMatch(/three tries for each pull request\. Here one of them got two\.$/);
    expect(after(3, 3)).toBe("To find out, run both again with more tries or more pull requests.");
    const lost = [{ caseId: "shop/a", bug: missed[0]!.bug, tries: 1, sure: false }];
    expect(released({ ...close, checks: [], lost }).text[0]).toBe(
      "It missed 1 serious bug that the current version found.",
    );
  });

  it("cannot be said without something to go by", () => {
    const reasons = ["running", "no_current", "mixed", "no_model", "judge", "gaps", "few"] as const;
    const why = reasons.map((unknown) => {
      const { answer, tone, text } = released({ verdict: "unknown", unknown });
      expect([answer, tone]).toEqual(["Cannot be said", "quiet"]);
      return text.join(" ");
    });
    expect(new Set(why).size).toBe(reasons.length);
    expect(why.every((text) => text.endsWith("."))).toBe(true);
  });

  it("says when the two versions are the same one", () => {
    const { text } = released({}, { current: reported() });
    expect(text.at(-1)).toBe(
      "Both evaluations ran with the same instructions, so they compare a version with itself.",
    );
  });

  it("never shows two numbers that differ as the same", () => {
    const row = (one: Check) =>
      section("The two versions", { release: { ...release, checks: [one] } }).at(-1);
    const found = (current: number, next: number) =>
      row(check({ measure: "bugs", current, next, target: current }));
    expect(found(88.9, 89.1)).toBe("Bugs found | 88.9% | 89.1% | At least 88.9% | Reached");
    expect(found(88.9, 88.9)).toBe("Bugs found | 89% | 89% | At least 89% | Reached");
    expect(row(check({ measure: "tokens", target: null, state: null }))).toBe(
      "Tokens for a review | 31K | 32K | – | No target",
    );
  });
});

describe("which model should review", () => {
  const results = [
    result(OPUS, { tokens: { input: 90_000, cached: 0, output: 10_000 } }),
    result(SONNET, { tokens: { input: 40_000, cached: 0, output: 5000 } }),
    result(HAIKU, { tokens: { input: 20_000, cached: 0, output: 5000 } }),
  ];
  const next = reported({ models: [OPUS, SONNET, HAIKU] });
  const say = (more: Partial<Data["choice"]>) => {
    const { answer, text } = chosen(more, { results, next });
    return [answer, ...text];
  };

  it("is the one in use, if it is the best or uses the fewest tokens of the best", () => {
    expect(say({ verdict: "keep", why: "best", level: [SONNET] })).toEqual([
      "Keep Claude Sonnet 5.6",
      "It reviews clearly better than all others that were tried.",
    ]);
    expect(say({ verdict: "keep", why: "frugal", level: [OPUS, SONNET] })).toEqual([
      "Keep Claude Sonnet 5.6",
      "Nothing tells it apart from Claude Opus 5.6 in how well it reviews.",
      "No other model as good as this uses much fewer tokens.",
    ]);
  });

  it("is another one, with what the switch brings", () => {
    expect(say({ verdict: "switch", why: "best", model: OPUS, level: [OPUS] })).toEqual([
      "Switch to Claude Opus 5.6",
      "It reviews clearly better than all others that were tried.",
      "Claude Sonnet 5.6, which is in use now, does worse.",
    ]);
    const level = [OPUS, SONNET, HAIKU];
    expect(say({ verdict: "switch", why: "frugal", model: HAIKU, level })).toEqual([
      "Switch to Claude Haiku 5.5",
      "Nothing tells it apart from Claude Opus 5.6 and Claude Sonnet 5.6 in how well it reviews.",
      "It uses 75% fewer tokens than Claude Opus 5.6.",
    ]);
  });

  it("says so if nobody knows how the one in use would do", () => {
    const other: Contender = { model: "google:gemini-4-hydrogen", effort: "medium" };
    const use = (inUse: Contender | null) =>
      say({ verdict: "use", why: "best", model: OPUS, level: [OPUS], inUse }).at(-1);
    expect(use(other)).toBe("Gemini 4 Hydrogen is in use now and was not tried.");
    expect(use(null)).toBe("Auto review has not said which model it uses now.");
  });

  it("cannot be said without something to compare", () => {
    for (const why of ["running", "alone", "sizes", "unscored", "few", "mixed"] as const) {
      const [answer, text] = say({ verdict: "unknown", why, model: null });
      expect(answer).toBe("Cannot be said");
      expect(text).toMatch(/\.$/);
    }
    // The other model of two is not "all others".
    expect(chosen({ verdict: "keep", why: "best", level: [SONNET] }).text[0]).toBe(
      "It reviews clearly better than the other one.",
    );
  });
});

describe("the bugs that it missed", () => {
  const SERIOUS = "The most serious bugs that it missed";
  const many = Array.from({ length: 5 }, (_, index) => ({
    ...missed[0]!,
    bug: { ...missed[0]!.bug, title: `Bug ${index}` },
    foundByOthers: index === 0,
  }));

  it("are on the first page, the gravest three of them", () => {
    expect(section(SERIOUS, { missed: many })).toEqual([
      "Claude Sonnet 5.6 never found 5 bugs. These are the gravest.",
      "Severity | Bug | Pull request | Found by another review",
      "High | Bug 0 | Add the tax | Yes",
      "High | Bug 1 | Add the tax | No",
      "High | Bug 2 | Add the tax | No",
    ]);
    expect(section("All bugs that it missed", { missed: many })).toHaveLength(7);
    // Without another version it is another model that found one.
    expect(section(SERIOUS, { missed: many.slice(0, 2), pair: null }).slice(0, 2)).toEqual([
      "Claude Sonnet 5.6 never found these.",
      "Severity | Bug | Pull request | Found by another model",
    ]);
  });

  it("can be none", () => {
    expect(section("Bugs that it missed", { missed: [] })).toEqual([
      "Claude Sonnet 5.6 found every planted bug at least once.",
    ]);
  });
});

describe("the first report of all", () => {
  const alone = documentOf(
    report({
      current: null,
      pair: null,
      changes: null,
      next: reported({ repeats: 1 }),
      release: { ...release, verdict: "unknown", unknown: "no_current", checks: [] },
    }),
  );

  it("is about the models, for there is no other version", () => {
    expect(alone.title).toBe("Auto review report: instructions of 28 Dec 2026");
    expect(alone.about).toBe(
      "Evaluation “Which one?” of 28 Dec 2026. 2 models on 10 pull requests whose bugs are known.",
    );
    expect(alone.decisions[0]!.answer).toBe("Cannot be said");
    expect(alone.summary[0]!.title).toBe("The models");
    expect(linesOf(alone.summary[0]!.parts)).toEqual([
      "Model | Score | Bugs found | False alarms in 10 reviews | Reviews that failed | Tokens for a review | Time for a review",
      expect.stringMatching(
        /^Claude Opus 5\.6 \| \d+ \| 96% \(43 of 45\) \| 2 \| 0% \| 32K \| 24.s$/,
      ),
      expect.stringMatching(
        /^Claude Sonnet 5\.6 \| \d+ \| 91% \(41 of 45\) \| 2 \| 0% \| 32K \| 24.s$/,
      ),
    ]);
    const titles = sectionsOf(alone).map(({ title }) => title);
    expect(titles).not.toContain("What changed in the instructions");
    // They are compared above, and nowhere again.
    expect(titles).not.toContain("How the models compare");
    const settings = sectionsOf(alone).at(-1)!;
    expect(linesOf(settings.parts).slice(0, 4)).toEqual([
      " | This version",
      "Evaluation | Which one?",
      "Instructions of the reviewer | 28 Dec 2026 `r2`",
      "Instructions of the judge | 20 Dec 2026 `j1`",
    ]);
  });

  it("warns that one try only shows large differences", () => {
    const sure = sectionsOf(alone).find(({ title }) => title === "What can be chance")!;
    expect(linesOf(sure.parts)[0]).toBe(
      "Each model reviewed each pull request once. A model does not say the same twice, so one try only shows large differences.",
    );
  });

  it("says little while nothing has a result", () => {
    const nothing = documentOf(
      report({
        ...report(),
        current: null,
        pair: null,
        subject: null,
        release: { ...release, verdict: "unknown", unknown: "running", checks: [] },
        choice: { ...choice, verdict: "unknown", why: "running", model: null },
        results: [result(OPUS, { reviews: 0, score: null })],
        missed: [],
        judge: {
          model: null,
          contestant: false,
          tested: null,
          sample: { size: 0, of: 0, count: 0 },
        },
      }),
    );
    expect(nothing.summary).toEqual([]);
    const trust = sectionsOf(nothing).find(({ title }) => title === "Who graded the findings")!;
    expect(linesOf(trust.parts)).toEqual(["No finding has a grade yet."]);
    expect(trust.link).toBeUndefined();
  });
});

describe("the details", () => {
  it("compare the kinds of pull requests and of bugs with the current version", () => {
    const now = result(SONNET, {
      groups: [
        group("standard", { bugs: share(14, 15) }),
        group("large", { bugs: share(0, 0), cases: 1, falseAlarms: 1 }),
      ],
    });
    const before = result(SONNET, { groups: [group("standard")] });
    const pair = { current: before, next: now };
    expect(section("By kind of pull request", { pair })).toEqual([
      "Reviews with Claude Sonnet 5.6, on the 10 pull requests that both versions have reviewed.",
      "Kind | Pull requests | Bugs found | False alarms in 10 reviews | Reviews that failed | Tokens for a review",
      "Standard | 10 | 93%, was 80% | 2 | 0% | 32K",
      "Large | 1 | – | 10 | 0% | 32K",
    ]);
    const bugs = section("By type of bug", { pair });
    expect(bugs[1]).toBe(" | Type | Current version | New version");
    expect(bugs[2]).toMatch(
      /^How grave it is \| .+ \| \d+% \(\d+ of \d+\) \| \d+% \(\d+ of \d+\)$/,
    );
    expect(section("By type of bug", { pair: null })[1]).toBe(" | Type | Bugs found");
  });

  it("tell what changed in the instructions", () => {
    const title = "What changed in the instructions";
    expect(section(title)).toEqual([
      "The instructions of the reviewer changed, from those of 20 Dec 2026 `r1` to those of 28 Dec 2026 `r2`.",
      "Changed: prompt “Finding problems”, 2 lines added and 1 removed.",
      "Changed: how much the model gets.",
      "The judge was told the same in both evaluations.",
    ]);
    const lines = { added: 4, removed: 0 };
    const tool = { kind: "tool", name: "search", lines } as const;
    expect(
      section(title, {
        changes: {
          reviewer: [
            { ...tool, change: "added" },
            { ...tool, change: "removed" },
          ],
          judge: [],
        },
      }).slice(1, 3),
    ).toEqual(["New: tool “search”.", "Gone: tool “search”."]);
    // Of versions from before the text was kept there is only the ID.
    expect(section(title, { changes: { reviewer: null, judge: null } })[0]).toMatch(
      /to those of 28 Dec 2026 `r2`\. The text of one of them was not kept/,
    );
    const next = reported({ instructions: { reviewer: [], judge: [] } });
    expect(section(title, { next })[0]).toMatch(/`r1` to some that are not known\.$/);
  });

  it("explain every review without a result", () => {
    const title = "Reviews that failed";
    expect(section(title)).toEqual(["None. Every review came to a result."]);
    const obstacles = [{ reason: "judge" as const, reviews: 2 }];
    expect(
      section(title, { shortfalls: [{ ...SONNET, reason: "time", reviews: 3 }], obstacles }),
    ).toEqual([
      "These came to no result because of the model. They count as if it had found nothing.",
      "Model | Why | Reviews",
      expect.stringMatching(/^Claude Sonnet 5\.6 \| .+ \| 3$/),
      "Something else kept these from a result. They say nothing about the models and do not count.",
      "Why | Reviews",
      expect.stringMatching(/ \| 2$/),
    ]);
    expect(section(title, { obstacles })[0]).toBe("No review failed because of a model.");
  });

  it("say how far one can trust the judge", () => {
    const trust = (more: Partial<Data["judge"]>) =>
      section("Who graded the findings", { judge: { ...judge, ...more } });
    const tested = judgeResult(OPUS.model, { right: share(90, 100), wrong: share(60, 80) });
    expect(trust({ tested })).toEqual([
      "Claude Opus 5.6 is the judge. It compares each finding with the known bugs, and does not know which model wrote it.",
      "It was tried on 180 findings whose grade is known. It recognised 90% of the right ones and saw through 75% of the wrong ones.",
      "People checked 10 of 20 grades that were picked at random, and agreed with 9 of them.",
      "It also graded its own findings, for it is one of the models here. That can favour it.",
    ]);
    const doubtful = trust({
      tested: null,
      contestant: false,
      sample: { size: 20, of: 0, count: 0 },
    });
    expect(doubtful.slice(1)).toEqual([
      expect.stringMatching(/^It was not tried on findings whose grade is known/),
      "Nobody has checked its grades by hand yet.",
    ]);
    expect(trust({ sample: { size: 0, of: 0, count: 0 } })).toContain(
      "There is no finding to check by hand.",
    );
  });

  it("tell how people take real findings", () => {
    const title = "How people take real findings";
    expect(section(title)).toEqual([
      "No request with findings of auto review was merged in the last weeks, so there is nothing to say yet.",
    ]);
    const tally = {
      findings: 40,
      requests: 12,
      liked: 0,
      disliked: 0,
      reacted: 0,
      answered: 0,
      fixed: 20,
      agreed: 4,
      rejected: 6,
      resolved: 2,
      ignored: 8,
    };
    const people = {
      weeks: 12,
      tally,
      objections: [
        { objection: "minor" as const, findings: 1 },
        { objection: "wrong" as const, findings: 5 },
      ],
    };
    expect(section(title, { people })).toEqual([
      "In the last 12 weeks, 12 merged requests had 40 findings of auto review, from all its versions and models.",
      "What people did | Findings",
      "Fixed the problem | 50% (20 of 40)",
      "Agreed, and did not fix it | 10% (4 of 40)",
      "Turned it down | 15% (6 of 40)",
      "Gave no answer | 25% (10 of 40)",
      expect.stringMatching(/^Why they turned one down: .+ \(5\) and .+ \(1\)\.$/),
    ]);
  });

  it("say what was not tested, and what can be chance", () => {
    expect(section("What was tested").map((line) => line.split(" | ").slice(0, 4))).toEqual([
      ["Kind", "Pull requests", "Planted bugs", "Without a bug"],
      ["Standard", "10 of 59", "15", "2"],
      ["Infrastructure", "0 of 12", "–", "–"],
      ["Languages: Go and TypeScript."],
    ]);
    expect(section("What this does not say").at(-1)).toBe(
      "This evaluation had none of these pull requests: infrastructure.",
    );
    expect(section("What can be chance").slice(0, 2)).toEqual([
      "Each model reviewed each pull request three times. What is shown is the average.",
      "Between the two versions, differences of up to 4 points in the bugs found, 0.6 false alarms in 10 reviews and 1,500 tokens for a review can be chance.",
    ]);
    // Where nothing varied there is nothing to warn of.
    const checks = release.checks.map((check) => ({ ...check, chance: 0 }));
    const rest = section("What can be chance", { release: { ...release, checks } });
    expect(rest).toHaveLength(3);
    expect(rest.at(-1)).toMatch(/lie in these ranges: Claude Opus 5\.6 \d+ to \d+ and Claude S/);
  });
});

describe("an evaluation of ever larger changes", () => {
  const SIZES = "How big a change they can handle";
  const grown = [
    result(OPUS, {
      reviews: 0,
      score: null,
      sizes: [size(0, 120, 6), size(8, 8400, 6)],
      handles: { lines: 8400, all: true },
    }),
    result(SONNET, { reviews: 0, score: null, sizes: [size(0, 120, 6)], handles: null }),
  ];
  const larger = { cases: 2, of: 6, bugs: 12, clean: 0 };

  it("shows on the first page what each model can handle", () => {
    const document = documentOf(
      report({
        pair: null,
        current: null,
        missed: [],
        results: grown,
        covered: [{ group: "standard", cases: 0, of: 59, bugs: 0, clean: 0 }],
        larger,
        release: { ...release, verdict: "unknown", unknown: "no_current", checks: [] },
        choice: { ...choice, verdict: "unknown", why: "sizes", model: null },
        next: reported({ cases: 2 }),
      }),
    );
    expect(document.decisions[1]!.text[0]).toMatch(/^This evaluation only had the same bugs/);
    expect(document.summary.map(({ title }) => title)).toEqual([SIZES]);
    const [, , ...rows] = linesOf(document.summary[0]!.parts);
    expect(rows).toEqual([
      expect.stringMatching(
        /^Claude Opus 5\.6 \| 8,400 lines or more \| .* in 120 lines \| .* in 8,400 lines$/,
      ),
      expect.stringMatching(/^Claude Sonnet 5\.6 \| Not known yet.* in 120 lines \| –$/),
    ]);
    const tested = sectionsOf(document).find(({ title }) => title === "What was tested")!;
    expect(tested.brief).toBe("2 pull requests with 12 bugs");
    expect(linesOf(tested.parts).at(2)).toMatch(
      /^The same bugs in ever larger changes \| 2 of 6 \| 12 \| 0 \|/,
    );
  });

  it("is only a detail beside models that have a score", () => {
    const results = [result(OPUS, { sizes: grown[0]!.sizes, handles: grown[0]!.handles })];
    const document = documentOf(report({ results, larger }));
    expect(document.summary.map(({ title }) => title)).not.toContain(SIZES);
    expect(sectionsOf(document).filter(({ title }) => title === SIZES)).toHaveLength(1);
  });
});

describe("the word on what is closed", () => {
  const briefs = (more: Partial<Data> = {}) =>
    Object.fromEntries(
      sectionsOf(documentOf(report(more))).map(({ title, brief }) => [title, brief]),
    );

  it("says what a section comes down to", () => {
    const groups = [
      group("standard", { bugs: share(14, 15) }),
      group("large", { bugs: share(3, 6) }),
      group("infrastructure", { bugs: share(0, 0) }),
    ];
    const now = briefs({ pair: null, results: [result(SONNET, { groups })] });
    expect(now["By kind of pull request"]).toBe("Weakest: large, 50% found");
    expect(now["Reviews that failed"]).toBe("None");
    expect(now["Who graded the findings"]).toBe("People agreed with 9 of 10 grades");
    expect(now["What can be chance"]).toBe("3 tries for each pull request");
    expect(now["What was tested"]).toBe("10 pull requests with 15 bugs");
    expect(now["How people take real findings"]).toBe("Nothing to say yet");
    expect(now["What changed in the instructions"]).toBe("2 changes");
  });

  it("counts every review without a result, whatever kept it from one", () => {
    const now = briefs({
      shortfalls: [{ ...SONNET, reason: "time", reviews: 3 }],
      obstacles: [{ reason: "judge", reviews: 2 }],
      judge: { ...judge, sample: { size: 20, of: 0, count: 0 } },
      next: reported({ repeats: 1 }),
    });
    expect(now["Reviews that failed"]).toBe("5 reviews");
    expect(now["Who graded the findings"]).toBe("Nobody has checked its grades yet");
    expect(now["What can be chance"]).toBe("One try for each pull request");
  });

  it("names nothing as the weakest where there is only one kind", () => {
    const groups = [group("standard", { bugs: share(14, 15) })];
    const now = briefs({ pair: null, results: [result(SONNET, { groups })] });
    expect(now["By kind of pull request"]).toBeUndefined();
  });
});

describe("the file", () => {
  it("is Markdown that says the same as the page", () => {
    const document = documentOf(report());
    const text = words.markdownOf(document);
    expect(text.split("\n").filter((line) => line.startsWith("#"))).toEqual([
      "# Auto review report: instructions of 28 Dec 2026",
      "## Can this version be released?",
      "## Which model should review?",
      ...document.summary.map(({ title }) => `## ${title}`),
      ...document.details.flatMap(({ title, sections }) => [
        `## ${title}`,
        ...sections.map(({ title }) => `### ${title}`),
      ]),
    ]);
    expect(text).toContain("\n**Ready.** It reaches every target.");
    expect(text).toContain(
      [
        "|   | Current version | New version | Target | Result |",
        "| --- | ---: | ---: | ---: | --- |",
        "| Bugs found | 89% | 91% | At least 89% | Reached |",
      ].join("\n"),
    );
    expect(text.endsWith("|\n")).toBe(true);
    // It is about what auto review can do. Nobody asked for names or prices.
    expect(text).not.toMatch(/Ada|\$|Check some of its grades/);
  });

  it("holds no tag and no broken table, whatever people call things", () => {
    const next = reported({ name: "<b>a | b</b>\nc" });
    const text = words.markdownOf(documentOf(report({ next })));
    expect(text).toContain("Evaluation “&lt;b>a | b&lt;/b> c” of");
    expect(text).toMatch(/\| Evaluation \| [^|]+ \| &lt;b>a \\\| b&lt;\/b> c \|/);
  });

  it("is called after the day of the instructions", () => {
    const name = (...reviewer: string[]) =>
      words.fileNameOf({ next: reported({ instructions: { reviewer, judge: [] } }) }, nameOf);
    expect([name("r2"), name("r3"), name("r1", "r2"), name("a1b2"), name()]).toEqual([
      "auto-review-28-dec-2026",
      "auto-review-28-dec-2026-2",
      "auto-review-20-dec-2026-and-28-dec-2026",
      // Nobody has heard of it, so there is only its ID.
      "auto-review-a1b2",
      "auto-review-report",
    ]);
  });
});

describe("a version of the instructions", () => {
  it("goes by its day, and by its number on that day if it is not the first", () => {
    expect(["r1", "r2", "r3", "j1", "r9"].map(nameOf)).toEqual([
      "20 Dec 2026",
      "28 Dec 2026",
      "28 Dec 2026 (2)",
      // What the judge is told has days of its own.
      "20 Dec 2026",
      "r9",
    ]);
  });
});
