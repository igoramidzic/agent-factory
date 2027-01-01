import { describe, expect, it } from "vitest";
import type { Report } from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import { markdownOf } from "../src/web/lib/evaluations/markdown";
import { versionNames } from "../src/web/lib/review-evaluations/versions";
import * as words from "../src/web/lib/review-evaluations/report";
import { briefsOf, under } from "./documents";
import {
  group,
  judgeResult,
  OPUS,
  report,
  reported,
  result,
  share,
  size,
  SONNET,
  time,
  versions,
} from "./evaluation-answers";

type Data = Json<Report>;

const nameOf = versionNames(versions);
const documentOf = (more: Partial<Data> = {}) => words.documentOf(report(more), nameOf);
const section = (title: string, more: Partial<Data> = {}) => under(documentOf(more), title)!;
const { missed, judge } = report();

describe("how well a model reviews", () => {
  const quality = (more: Partial<Data> = {}) => documentOf(more).decisions[0]!;

  it("is the bugs that it finds, with what else counts", () => {
    expect(quality()).toEqual({
      question: "How well does it review?",
      answer: "It finds 91% of the bugs",
      text: [
        "It raises 6 false alarms in 30 reviews.",
        "Its score is 80 of 100. On other pull requests like these, it would mostly lie between 70 and 90.",
      ],
    });
  });

  it("says what is not there yet, and what came to nothing", () => {
    const { text } = quality({
      evaluation: reported({ state: "running" }),
      result: result(SONNET, { unfinished: 2 }),
    });
    expect(text[0]).toBe("Not all reviews are there yet.");
    expect(text.at(-1)).toBe("2 reviews of 10 came to no result.");
  });

  it("goes by false alarms where there was no bug to find", () => {
    const { answer, text } = quality({
      result: result(SONNET, { score: null, bugs: share(0, 0) }),
    });
    expect(answer).toBe("It raises 2 false alarms in 10 reviews");
    expect(text).toEqual(["None of these pull requests has a planted bug, so there is no score."]);
  });

  it("cannot be said of ever larger changes, but what it can handle is on the first page", () => {
    const grown = result(SONNET, {
      reviews: 0,
      score: null,
      handles: { lines: 1190, all: false },
      sizes: [size(0, 170, 14), size(8, 3980, 3)],
    });
    expect(quality({ result: grown })).toMatchObject({ answer: "Cannot be said", tone: "quiet" });
    const document = documentOf({ result: grown });
    expect(document.summary.map(({ title }) => title)).toEqual(["How big a change it can handle"]);
    expect(section("How big a change it can handle", { result: grown })).toEqual([
      "The same bugs each time, in a change that gets larger.",
      " | It can handle | Found in the smallest | In the largest",
      "Claude Sonnet 5.6 (low) | up to 1,200 lines | 88% (14 of 16) in 170 lines | 19% (3 of 16) in 3,980 lines",
    ]);
    // Beside a score it is only a detail, and a line among the numbers.
    const both = documentOf({ result: { ...grown, reviews: 10, score: result(SONNET).score } });
    expect(both.summary.map(({ title }) => title)).not.toContain("How big a change it can handle");
    expect(under(both, "How big a change it can handle")).toHaveLength(3);
    expect(under(both, "The numbers")).toContain(
      "How big a change it can handle | Up to about 1,200 lines",
    );
  });

  it("has each number by itself, which is a line in a file", () => {
    expect(section("The numbers")).toEqual([
      " | Result",
      "Score | 80 of 100 (70 to 90 on others like these)",
      "Bugs found | 91% (41 of 45)",
      "False alarms | 6 (wrong findings in 30 reviews)",
      "No false alarm where there is no bug | 100% (2 of 2 pull requests)",
      "Reviews that failed | 0% (0 of 30)",
      "Tokens and time for a review | 32K (tokens, in 24 s)",
    ]);
  });
});

describe("how long a review takes", () => {
  const title = "How long a review takes";

  it("is told by the size of the change", () => {
    const times = [
      time(0, 99),
      time(1000, 4999, { reviews: 2, median: 90, most: null, longest: 100 }),
    ];
    const document = documentOf({ result: result(SONNET, { times }) });
    expect(under(document, title)).toEqual([
      "Bigger changes take longer, so these times are apart by how many lines were changed. The time of the judge is not in them.",
      "Changed lines | Reviews | Half are done within | 9 of 10 are done within | The longest",
      "Under 100 lines | 10 | 24 s | 40 s | 1 min 5 s",
      "1,000 to 4,999 lines | 2 | 1 min 30 s | Too few to say | 1 min 40 s",
    ]);
    expect(briefsOf(document)[title]!.replaceAll("\u00a0", " ")).toBe(
      "24 s (under 100 lines) and 1 min 30 s (1,000 to 4,999 lines)",
    );
  });

  it("is left out of a report that was saved before it was in there", () => {
    const { times: _, ...before } = result(SONNET);
    expect(section(title, { result: before })).toBeUndefined();
  });
});

describe("whether the grades can be trusted", () => {
  const grades = (more: Partial<Data["judge"]>) =>
    documentOf({ judge: { ...judge, ...more } }).decisions[1]!;
  const nobody = { size: 20, of: 0, count: 0 };

  it("goes by people first, then by what is known, and warns of neither", () => {
    expect(grades({})).toEqual({
      question: "Can the grades be trusted?",
      answer: "People agreed with 9 of 10 grades",
      text: [
        "Claude Opus 5.6 graded the findings.",
        "It gave 98% of the grades that were known before.",
      ],
    });
    expect(grades({ sample: nobody })).toMatchObject({
      answer: "It is right about 98% of known grades",
      text: [
        "Claude Opus 5.6 graded the findings.",
        "Nobody has checked the grades of this evaluation by hand yet.",
      ],
    });
    expect(grades({ sample: nobody, tested: null })).toMatchObject({
      answer: "Not checked yet",
      tone: "warn",
    });
    expect(grades({ model: null })).toMatchObject({ answer: "No grades yet", text: [] });
  });

  it("says when a model graded itself", () => {
    const itself = "graded itself. That can favour it.";
    expect(grades({ itself: true }).text[1]).toContain(itself);
    expect(
      section("Who graded the findings", { judge: { ...judge, itself: true } }).at(-1),
    ).toContain(itself);
  });

  it("is told in full below", () => {
    const trust = (more: Partial<Data["judge"]>) =>
      section("Who graded the findings", { judge: { ...judge, ...more } });
    const tested = judgeResult(OPUS.model, { right: share(90, 100), wrong: share(60, 80) });
    expect(trust({ tested })).toEqual([
      "Claude Opus 5.6 is the judge. It compares each finding with the known bugs, and does not know which model wrote it.",
      "It was tried on 180 findings whose grade is known. It recognised 90% of the right ones and saw through 75% of the wrong ones.",
      "People checked 10 of 20 grades that were picked at random, and agreed with 9 of them.",
    ]);
    expect(trust({ tested: null, sample: nobody }).slice(1)).toEqual([
      expect.stringMatching(/^It was not tried on findings whose grade is known/),
      "Nobody has checked its grades by hand yet.",
    ]);
    expect(trust({ sample: { size: 0, of: 0, count: 0 } })).toContain(
      "There is no finding to check by hand.",
    );
    expect(trust({ model: null })).toEqual(["No finding has a grade yet."]);
  });
});

describe("the bugs that it missed", () => {
  const bugs = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...missed[0]!, title: `Change ${index}` }));

  it("are on the first page, the gravest three of them", () => {
    const title = "The most serious bugs that it missed";
    expect(section(title)).toEqual([
      "It never found this one.",
      "Severity | Bug | Pull request | Found in another evaluation",
      "High | The tax counts twice | Add the tax | Yes",
    ]);
    const many = section(title, { missed: bugs(5) });
    expect(many[0]).toBe("It never found 5 bugs. These are the gravest.");
    expect(many).toHaveLength(5);
    expect(section("All bugs that it missed", { missed: bugs(5) })).toHaveLength(6);
    expect(section(title, { missed: bugs(2) })[0]).toBe("It never found these.");
  });

  it("can be none", () => {
    const none = (more = {}) => section("Bugs that it missed", { missed: [], ...more });
    expect(none()).toEqual(["None. It found every planted bug at least once."]);
    expect(none({ result: result(SONNET, { bugs: share(0, 0) }) })).toEqual([
      "There was none to find.",
    ]);
  });
});

describe("what it is about", () => {
  it("is one model, and whether that is what reviews real requests", () => {
    const { title, about } = documentOf();
    expect(title).toBe("Auto review with Claude Sonnet 5.6 (low)");
    expect(about).toBe(
      "Evaluation “A first look” of 28 Dec 2026, with the instructions of 28 Dec 2026. 10 pull requests whose bugs are known, three times each. Real requests are reviewed just like this now.",
    );
    const use = (inUse: Data["inUse"]) => documentOf({ inUse }).about.split("each. ")[1];
    expect(use({ ...SONNET, instructions: "r3" })).toBe(
      "This model reviews real requests now, with other instructions.",
    );
    expect(use({ ...SONNET, instructions: null })).toBe("This model reviews real requests now.");
    expect(use({ ...OPUS, instructions: "r2" })).toBe(
      "Real requests are reviewed by Claude Opus 5.6 (low) now.",
    );
    expect(use(null)).toBe("Auto review has not said yet what it uses now.");
  });

  it("has its settings, with the ID of each version", () => {
    const settings = section("Settings");
    expect(settings).toContain("Reviewer | Claude Sonnet 5.6 (low)");
    expect(settings).toContain("Instructions of the reviewer | 28 Dec 2026 `r2`");
    expect(settings).toContain("Judge | Claude Opus 5.6");
    const unknown = reported({ instructions: { reviewer: [], judge: ["j9"] }, judge: null });
    const bare = section("Settings", { evaluation: unknown });
    expect(bare).toContain("Instructions of the reviewer | –");
    // Nobody has heard of it, so there is only its ID.
    expect(bare).toContain("Instructions of the judge | `j9`");
    expect(documentOf({ evaluation: unknown }).about).toContain("instructions that are not known");
  });
});

describe("the details", () => {
  it("tell the kinds of pull requests and of bugs apart", () => {
    const groups = [
      group("standard", { bugs: share(14, 15) }),
      group("large", { bugs: share(3, 6), unfinished: 1 }),
      group("infrastructure", { bugs: share(0, 0) }),
    ];
    const given = { result: result(SONNET, { groups }) };
    expect(section("By kind of pull request", given)).toEqual([
      "Kind | Pull requests | Bugs found | False alarms in 10 reviews | Reviews that failed | Tokens for a review",
      "Standard | 10 | 93% (14 of 15) | 2 | 0% | 32K",
      "Large | 10 | 50% (3 of 6) | 2 | 10% | 32K",
      "Infrastructure | 10 | – | 2 | 0% | 32K",
    ]);
    expect(section("By type of bug").slice(0, 4)).toEqual([
      " | Type | Bugs found",
      "How grave it is | High | 100% (6 of 6)",
      " | Medium | 67% (4 of 6)",
      " | Low | 67% (2 of 3)",
    ]);
  });

  it("explain every review without a result", () => {
    const title = "Reviews that failed";
    expect(section(title)).toEqual(["None. Every review came to a result."]);
    const obstacles = [{ reason: "judge" as const, reviews: 2 }];
    expect(section(title, { shortfalls: [{ reason: "time", reviews: 3 }], obstacles })).toEqual([
      "These came to no result because of the model. They count as if it had found nothing.",
      "Why | Reviews",
      expect.stringMatching(/ \| 3$/),
      "Something else kept these from a result. They say nothing about the model and do not count.",
      "Why | Reviews",
      expect.stringMatching(/ \| 2$/),
    ]);
    expect(section(title, { obstacles })[0]).toBe("No review failed because of the model.");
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
    const larger = { cases: 12, of: 12, bugs: 96, clean: 0 };
    expect(section("What was tested", { larger })[3]).toMatch(
      /^The same bugs in ever larger changes \| 12 \| 96 \| 0 \| /,
    );
    expect(section("What this does not say").at(-1)).toBe(
      "This evaluation had none of these pull requests: infrastructure.",
    );
    expect(section("What can be chance")[0]).toBe(
      "It reviewed each pull request three times. What is shown is the average.",
    );
    expect(section("What can be chance", { evaluation: reported({ repeats: 1 }) })[0]).toMatch(
      /^It reviewed each pull request once\. A model does not say the same twice/,
    );
  });

  it("have a word each on what they come down to", () => {
    const now = briefsOf(documentOf());
    expect(now["Reviews that failed"]).toBe("None");
    expect(now["Who graded the findings"]).toBe("People agreed with 9 of 10 grades");
    expect(now["What can be chance"]).toBe("3 tries for each pull request");
    expect(now["What was tested"]).toBe("10 pull requests with 15 bugs");
    expect(now["How people take real findings"]).toBe("Nothing to say yet");
    // There is only one kind, so none is the weakest.
    expect(now["By kind of pull request"]).toBeUndefined();
    const groups = [
      group("standard", { bugs: share(14, 15) }),
      group("large", { bugs: share(3, 6) }),
    ];
    const other = briefsOf(
      documentOf({
        result: result(SONNET, { groups }),
        // Whatever kept a review from a result, it counts here.
        shortfalls: [{ reason: "time", reviews: 3 }],
        obstacles: [{ reason: "judge", reviews: 2 }],
        judge: { ...judge, sample: { size: 20, of: 0, count: 0 } },
        evaluation: reported({ repeats: 1 }),
      }),
    );
    expect(other["By kind of pull request"]).toBe("Weakest: large, 50% found");
    expect(other["Reviews that failed"]).toBe("5 reviews");
    expect(other["Who graded the findings"]).toBe("Nobody has checked its grades yet");
    expect(other["What can be chance"]).toBe("One try for each pull request");
  });
});

describe("the file", () => {
  it("is Markdown that says the same as the page", () => {
    const document = documentOf();
    const text = markdownOf(document);
    expect(text.split("\n").filter((line) => line.startsWith("#"))).toEqual([
      "# Auto review with Claude Sonnet 5.6 (low)",
      "## How well does it review?",
      "## Can the grades be trusted?",
      ...document.summary.map(({ title }) => `## ${title}`),
      ...document.details.flatMap(({ title, sections }) => [
        `## ${title}`,
        ...sections.map(({ title }) => `### ${title}`),
      ]),
    ]);
    expect(text).toContain("\n**It finds 91% of the bugs.** It raises 6 false alarms");
    expect(text).toContain(
      [
        "|   | Result |",
        "| --- | ---: |",
        "| Score | 80 of 100 (70 to 90 on others like these) |",
      ].join("\n"),
    );
    expect(text.endsWith("|\n")).toBe(true);
    // It is about what auto review can do. Nobody asked for names or prices.
    expect(text).not.toMatch(/Ada|\$|Check some of its grades/);
  });

  it("holds no tag and no broken table, whatever people call things", () => {
    const text = markdownOf(documentOf({ evaluation: reported({ name: "<b>a | b</b>\nc" }) }));
    expect(text).toContain("Evaluation “&lt;b>a | b&lt;/b> c” of");
    expect(text).toContain("| Evaluation | &lt;b>a \\| b&lt;/b> c |");
  });

  it("is called after the model and the day of its instructions", () => {
    const name = (...reviewer: string[]) =>
      words.fileNameOf({ evaluation: reported({ instructions: { reviewer, judge: [] } }) }, nameOf);
    const model = "auto-review-claude-sonnet-5-6-low";
    expect([name("r2"), name("r3"), name("r1", "r2"), name()]).toEqual([
      `${model}-28-dec-2026`,
      `${model}-28-dec-2026-2`,
      `${model}-20-dec-2026-28-dec-2026`,
      model,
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
