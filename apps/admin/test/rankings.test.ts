import { describe, expect, it } from "vitest";
import { chatRankingOf } from "../src/web/lib/chat-evaluations/ranking";
import { bestOf, distinct } from "../src/web/lib/evaluations/comparing";
import type { ReportDocument } from "../src/web/lib/evaluations/document";
import { chatReportOf, kept, reviewReportOf } from "../src/web/lib/evaluations/reports";
import { rankingOf } from "../src/web/lib/review-evaluations/ranking";
import { versionNames } from "../src/web/lib/review-evaluations/versions";
import * as chats from "./chat-answers";
import { under } from "./documents";
import {
  compared,
  group,
  ranked,
  report,
  reported,
  result,
  reviewContent,
  size,
  SONNET,
  versions,
} from "./evaluation-answers";

const nameOf = versionNames(versions);
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const decided = ({ decisions }: ReportDocument) =>
  decisions.map(({ question, answer, text }) => [question, answer, plain(text.join(" "))]);
const [ONE, TWO, THREE] = ranked().ranked as [
  ReturnType<typeof ranked>["ranked"][number],
  ReturnType<typeof ranked>["ranked"][number],
  ReturnType<typeof ranked>["ranked"][number],
];

describe("three or four evaluations of auto review", () => {
  it("say which review best, and which of them are too close to tell apart", () => {
    const document = rankingOf(ranked(), nameOf);
    expect(document.title).toBe("Claude Opus 5.6, Claude Sonnet 5.6 and Claude Haiku 5.5 compared");
    expect(plain(document.about)).toBe(
      "3 evaluations of auto review beside each other, on the 10 pull requests that all of them have reviewed.",
    );
    expect(decided(document)).toEqual([
      [
        "Which one reviews best?",
        "Claude Opus 5.6 or Claude Sonnet 5.6",
        "These are too close to tell apart. Claude Opus 5.6 finds 12 of 15 bugs and raises 2 false alarms in 10 reviews. Claude Sonnet 5.6 finds 12 of 15 bugs and raises 2 false alarms in 10 reviews. Claude Opus 5.6 is ahead of Claude Haiku 5.5 by 28 points, in a score from 0 to 100. To find out, run them with more tries or more pull requests.",
      ],
      [
        "What is not the same in them?",
        "The model",
        "Claude Opus 5.6, Claude Sonnet 5.6 and Claude Haiku 5.5. All of them have reviewed 10 pull requests that were the same. Only these count here.",
      ],
    ]);
    expect(under(document, "Side by side")!.map((line) => line.replace(/ \|/g, "|"))).toEqual(
      [
        "| Score| Bugs found| False alarms in 10 reviews| Reviews that failed| Tokens for a review| Time for a review| Beside the best",
        "Claude Opus 5.6| 88| 80% (12 of 15)| 2| 0%| 32K| 24 s| Best",
        "Claude Sonnet 5.6| 85| 80% (12 of 15)| 2| 0%| 32K| 24 s| Can be chance",
        "Claude Haiku 5.5| 60| 80% (12 of 15)| 2| 0%| 32K| 24 s| 28 points behind",
      ].map((line) => line.replace(/^\|/, "|")),
    );
    expect(under(document, "Bugs that only some of them found")).toEqual([
      "At least once, all of them found 11 bugs, and none of them found 1. 2 were only found by some.",
      "Severity | Bug | Pull request | Found by | Never found by",
      "High | The tax counts twice | Add the tax | Claude Opus 5.6 and Claude Sonnet 5.6 | Claude Haiku 5.5",
      "Low | It comes late | Add the tax | Claude Sonnet 5.6 | Claude Opus 5.6 and Claude Haiku 5.5",
    ]);
    expect(under(document, "What can be chance")![0]).toBe(
      "Each pull request was reviewed three times in all of them.",
    );
  });

  it("name the best alone where it is clearly ahead of all others", () => {
    const [best] = rankingOf(
      ranked({ ranked: [ONE, { ...TWO, behind: { by: 12, tied: false } }, THREE] }),
      nameOf,
    ).decisions;
    expect(best!.answer).toBe("Claude Opus 5.6");
    expect(plain(best!.text.at(-1)!)).toBe(
      "Claude Opus 5.6 is ahead of Claude Sonnet 5.6 by 12 points and Claude Haiku 5.5 by 28 points, in a score from 0 to 100.",
    );
  });

  it("name none where chance alone could put them in this order", () => {
    const single = (one: typeof ONE, behind: typeof ONE.behind) => ({
      ...one,
      evaluation: { ...one.evaluation, repeats: 1 },
      behind,
    });
    const close = { by: 1, tied: true };
    const [best] = rankingOf(
      ranked({ ranked: [single(ONE, null), single(TWO, close), single(THREE, close)] }),
      nameOf,
    ).decisions;
    expect(best!.answer).toBe("Too close to tell");
    expect(best!.text.at(-1)).toBe("To find out, run them with three tries for each pull request.");
  });

  it.each([
    ["running", /^Not all reviews/],
    ["mixed", /^The instructions changed while/],
    ["judge", /same judge/],
    ["sizes", /ever larger changes/],
    ["gaps", /too many reviews have no result/],
    ["few", /at least five/],
  ] as const)("say why nothing can be said: %s", (unknown, text) => {
    const document = rankingOf(
      ranked({ unknown, ranked: [ONE, TWO, THREE].map((one) => ({ ...one, behind: null })) }),
      nameOf,
    );
    expect(document.decisions[0]).toMatchObject({ answer: "Cannot be said", tone: "quiet" });
    expect(document.decisions[0]!.text[0]).toMatch(text);
    const [note, columns] = under(document, "Side by side")!;
    expect(note).toMatch(/^These numbers are what came out/);
    expect(columns).not.toContain("Beside the best");
  });

  it("say so if they are the same, or have no score", () => {
    const [same, differ] = rankingOf(ranked({ differs: [] }), nameOf).decisions;
    expect([same!.answer, differ!.answer]).toEqual(["They are the same", "Nothing"]);
    const [none] = rankingOf(
      ranked({ ranked: [{ ...ONE, result: result(SONNET, { score: null }) }, TWO, THREE] }),
      nameOf,
    ).decisions;
    expect(none!.answer).toBe("Cannot be said");
    expect(none!.text[0]).toContain("planted bug");
  });

  it("are called after their instructions, if these differ", () => {
    const told = (id: string, version: string) => ({
      ...ONE,
      evaluation: reported({ id, instructions: { reviewer: [version], judge: ["j1"] } }),
    });
    const several = [told("a", "r1"), told("b", "r2"), told("c", "r0")];
    expect(rankingOf(ranked({ differs: ["instructions"], ranked: several }), nameOf).title).toBe(
      `${["r1", "r2", "r0"]
        .map((version) => `Instructions of ${nameOf(version)}`)
        .join(", ")
        .replace(/, (?=[^,]*$)/, " and ")} compared`,
    );
    const both = rankingOf(ranked({ differs: ["model", "instructions"] }), nameOf);
    expect(both.decisions[0]!.text.at(-1)).toMatch(/cannot say which of them made the difference/);
    expect(both.decisions[1]!.answer).toBe("The model and the instructions");
  });

  it("have nothing side by side without a pull request in common", () => {
    const document = rankingOf(
      ranked({
        unknown: "few",
        cases: 0,
        found: { all: 0, none: 0 },
        some: [],
        ranked: [ONE, TWO, THREE].map((one) => ({ ...one, result: null, behind: null })),
      }),
      nameOf,
    );
    expect(document.summary).toEqual([]);
    expect(document.details.map(({ title }) => title)).toEqual(["Background"]);
  });

  it("say more of many bugs, and of ever larger changes", () => {
    const [some] = ranked().some;
    const sizes = [size(400, 3, 3), size(1000, 1, 3)];
    const document = rankingOf(
      ranked({
        some: Array.from({ length: 7 }, () => some!),
        ranked: [ONE, TWO, THREE].map((one) => ({
          ...one,
          result: { ...one.result!, groups: [group("standard")], sizes },
        })),
      }),
      nameOf,
    );
    expect(under(document, "Bugs that only some of them found")).toHaveLength(7);
    expect(under(document, "All bugs that only some of them found")).toHaveLength(8);
    expect(under(document, "How big a change they can handle")!.length).toBeGreaterThan(2);
    expect(under(document, "By kind of pull request")!.length).toBeGreaterThan(1);
  });
});

describe("three or four evaluations of the chats", () => {
  const { ranked } = chats;
  const [first, second, third] = ranked().ranked;

  it("say which handle long chats best, and what only some did right", () => {
    const document = chatRankingOf(ranked());
    expect(document.title).toBe("Claude Opus 5.6, Gemini 4 Hydrogen and Claude Haiku 5.5 compared");
    expect(decided(document)).toEqual([
      [
        "Which one handles long chats best?",
        "Claude Opus 5.6 or Gemini 4 Hydrogen",
        "These are too close to tell apart. Claude Opus 5.6 gets 86% of the chats right. Gemini 4 Hydrogen gets 79% of the chats right. Claude Opus 5.6 is ahead of Claude Haiku 5.5 by 43 points, in long chats done right. To find out, run them with three tries for each test chat.",
      ],
      [
        "What is not the same in them?",
        "The model",
        "Claude Opus 5.6, Gemini 4 Hydrogen and Claude Haiku 5.5. All of them have held 57 short and 14 long chats that were the same. Only these count here.",
      ],
    ]);
    expect(under(document, "Side by side")!.at(-1)).toBe(
      "Claude Haiku 5.5 | 43% | 90% (18 of 20) | 98% (56 of 57) | 21 s | 412K | 43 points behind",
    );
    // The long ones first.
    expect(under(document, "Test chats that only some of them did right")!.slice(2)).toEqual([
      "Mends the shipping price | Long | 1 of 1 | 0 of 1 | 0 of 3",
      "Answers from a file | Short | 1 of 1 | 1 of 1 | 0 of 3",
    ]);
    expect(under(document, "The long chats by what they show")).toHaveLength(3);
  });

  it.each([
    ["running", /not over|Not all test chats/],
    ["graded", /same model for the person/],
    ["gaps", /too many long chats have no result/],
    ["few", /at least five/],
  ] as const)("say why nothing can be said: %s", (unknown, text) => {
    const [best] = chatRankingOf(ranked({ unknown })).decisions;
    expect(best!.answer).toBe("Cannot be said");
    expect(best!.text[0]).toMatch(text);
  });

  it("only say where everything works if no long chat is in common", () => {
    const shorts = (counts: number[]) =>
      chatRankingOf(
        ranked({
          unknown: "few",
          shared: { short: 57, long: 0 },
          some: [],
          ranked: [first!, second!, third!].map((one, at) => ({
            ...one,
            score: null,
            pace: null,
            behind: null,
            short: { count: counts[at]!, of: 57 },
          })),
        }),
      );
    const document = shorts([57, 56, 1]);
    expect(decided(document)[0]).toEqual([
      "In which of them does everything work?",
      "Claude Opus 5.6",
      "Gemini 4 Hydrogen: 56 of 57 short chats work. Claude Haiku 5.5: 1 of 57 short chats works. They have no long chat in common, so this does not say which one works best with somebody.",
    ]);
    expect(under(document, "Side by side")![0]).toBe(" | Short chats that work");
    expect(under(document, "The long chats by what they show")).toBeUndefined();
    expect(under(document, "Test chats that only some of them did right")).toHaveLength(1);
    expect(shorts([57, 57, 57]).decisions[0]!.answer).toBe("In all of them");
    expect(shorts([1, 2, 3]).decisions[0]!.answer).toBe("In none");
  });

  it("say so if they are the same, or have nothing in common", () => {
    expect(chatRankingOf(ranked({ differs: [] })).decisions[0]!.answer).toBe("They are the same");
    const document = chatRankingOf(
      ranked({ unknown: "few", shared: { short: 0, long: 0 }, some: [] }),
    );
    expect(document.decisions[0]!.answer).toBe("Cannot be said");
    expect(document.summary).toEqual([]);
  });

  it("go by the commit of the app, if it is not the same", () => {
    const commit = (one: typeof first, revision: string) => ({
      ...one!,
      evaluation: { ...one!.evaluation, model: chats.FAST, revision },
    });
    const document = chatRankingOf(
      ranked({
        differs: ["model", "app"],
        ranked: [commit(first, "aaaaaaaa11"), commit(second, "bbbbbbbb11"), third!],
      }),
    );
    expect(document.title).toBe(
      "Gemini 4 Hydrogen, commit aaaaaaaa, Gemini 4 Hydrogen, commit bbbbbbbb and Claude Haiku 5.5 compared",
    );
    expect(document.decisions[0]!.text.at(-1)).toMatch(/cannot say which of them made/);
  });
});

describe("the parts of these", () => {
  it("tell apart those that would be called the same", () => {
    expect(distinct(["A", "B"], ["x", "y"])).toEqual(["A", "B"]);
    expect(distinct(["A", "A", "B"], ["", "x", ""], ["1", "2", "3"])).toEqual(["A", "A, x", "B"]);
    expect(distinct(["A", "A", "B"], ["x", "x", "y"])).toEqual(["A, x (1)", "A, x (2)", "B"]);
  });

  it("say what is less than a point as that", () => {
    const { text } = bestOf({
      question: "Which?",
      labels: ["A", "B"],
      behind: [null, { by: 0.3, tied: false }],
      unit: "in all",
      numbers: () => "does it",
      toFindOut: "Try again.",
    });
    expect(text).toEqual(["A does it.", "A is ahead of B by less than a point, in all."]);
  });
});

describe("a report as it was kept", () => {
  const at = { createdAt: "2026-12-30T12:00:00.000Z" };

  it.each([
    ["one", reviewReportOf(reviewContent.one()), "auto-review-claude-sonnet-5-6-low-28-dec-2026"],
    ["more", reviewReportOf(reviewContent.more()), "auto-review-3-evaluations-28-dec-2026"],
    [
      "one of the chats",
      chatReportOf(chats.chatContent.one()),
      "chats-gemini-4-hydrogen-30-dec-2026",
    ],
    [
      "more of the chats",
      chatReportOf(chats.chatContent.more()),
      "chats-3-evaluations-30-dec-2026",
    ],
  ])("has a file name that says what it is about: %s", (_, { file }, expected) => {
    expect(file).toBe(expected);
  });

  it("names the evaluations in the order of the report", () => {
    const ids = ({ subjects }: ReturnType<typeof reviewReportOf>) => subjects.map(({ id }) => id);
    expect(ids(reviewReportOf(reviewContent.two(compared())))).toEqual(["e1", "e0"]);
    expect(ids(reviewReportOf(reviewContent.more()))).toEqual(["e1", "e0", "e2"]);
    expect(ids(chatReportOf(chats.chatContent.two()))).toEqual(["r2", "r1"]);
  });

  it("goes by its name, and leads nowhere", () => {
    const made = reviewReportOf(reviewContent.one(report()));
    const leads = ({ details }: ReportDocument) =>
      details.flatMap(({ sections }) => sections).some((one) => "link" in one);
    expect(leads(made.document)).toBe(true);
    const { document, file } = kept(made, { ...at, name: "For January" });
    expect([document.title, file]).toEqual(["For January", "for-january"]);
    expect(document.about).toMatch(/^Auto review with .+\. Evaluation .+ Saved on 30 Dec 2026\.$/);
    expect(leads(document)).toBe(false);
  });

  it("keeps the usual file name where its own has no letters", () => {
    const made = reviewReportOf(reviewContent.one());
    expect(kept(made, { ...at, name: "!!!" }).file).toBe(made.file);
    expect(kept(made, { ...at, name: "" }).document.title).toBe(made.document.title);
  });
});
