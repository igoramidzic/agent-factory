import { describe, expect, it } from "vitest";
import type { Compared } from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import { comparisonFileOf, comparisonOf } from "../src/web/lib/review-evaluations/comparison";
import { versionNames } from "../src/web/lib/review-evaluations/versions";
import { briefsOf, under } from "./documents";
import {
  check,
  compared,
  OPUS,
  released,
  reported,
  result,
  share,
  size,
  SONNET,
  time,
  versions,
} from "./evaluation-answers";

type Data = Json<Compared>;

const nameOf = versionNames(versions);
const answerOf = (data: Data) => comparisonOf(data, nameOf).decisions[0]!;
const section = (data: Data, title: string) => under(comparisonOf(data, nameOf), title)!;
const [LOST] = compared().only.next;

describe("two models side by side", () => {
  it("says which one reviews better, and what that takes", () => {
    const document = comparisonOf(compared(), nameOf);
    expect(document.title).toBe("Claude Opus 5.6 beside Claude Sonnet 5.6");
    expect(document.about).toBe(
      "Evaluation “Claude Opus 5.6 (low)” beside “Claude Sonnet 5.6 (low)”, on the 10 pull requests that both have reviewed.",
    );
    expect(document.decisions).toEqual([
      {
        question: "Which one reviews better?",
        answer: "Claude Opus 5.6",
        text: [
          "It is 8 points ahead, in a score from 0 to 100.",
          "It finds 91% of the bugs, and the other one 80%. It raises 2 false alarms in 10 reviews, and the other one 2.4.",
          "Claude Sonnet 5.6 uses 50% fewer tokens.",
        ],
      },
      {
        question: "What is not the same in them?",
        answer: "The model",
        text: [
          "Claude Sonnet 5.6 and Claude Opus 5.6.",
          "Both have reviewed 10 pull requests that were the same. Only these count here.",
          "Left out: 2 that were only reviewed with Claude Sonnet 5.6.",
        ],
      },
    ]);
  });

  it("goes the other way as well", () => {
    const { answer, text } = answerOf(compared({ lead: { by: -0.3, tied: false } }));
    expect(answer).toBe("Claude Sonnet 5.6");
    expect(text[0]).toBe("It is less than a point ahead, in a score from 0 to 100.");
    expect(text[1]).toMatch(/^It finds 80% of the bugs, and the other one 91%/);
  });

  it("names the one with fewer tokens where nothing tells them apart", () => {
    const tied = (more: Partial<Data> = {}) =>
      answerOf(compared({ lead: { by: 2, tied: true }, ...more }));
    expect(tied()).toEqual({
      question: "Which one reviews better?",
      answer: "Too close to tell",
      text: [
        "Nothing tells them apart in how well they review.",
        "Claude Sonnet 5.6 uses 50% fewer tokens.",
        "To find out, run both with more tries or more pull requests.",
      ],
    });
    // A few percent are not worth a word.
    const { checks } = compared();
    const close = [...checks.slice(0, 3), check("tokens", 32_000, 31_000)];
    const { text } = tied({ checks: close, base: reported({ id: "e0", repeats: 1 }) });
    expect(text).toHaveLength(2);
    expect(text[1]).toMatch(/three tries for each pull request\. Here one try is all that both/);
    expect(tied({ base: reported({ repeats: 2 }) }).text.at(-1)).toMatch(/Here there were two\.$/);
  });

  it("has no score where there was no bug to find", () => {
    const { answer, text } = answerOf(compared({ lead: null }));
    expect(answer).toBe("Cannot be said");
    expect(text[0]).toMatch(/^None of the pull requests that both have reviewed has a planted bug/);
  });

  it("puts each number beside the other, and says what can be chance", () => {
    expect(section(compared(), "Side by side")).toEqual([
      " | Claude Sonnet 5.6 | Claude Opus 5.6 | Difference",
      "Score | 80 | 88 | 8 points more",
      "Bugs found | 80% | 91% | 11 points more",
      "False alarms in 10 reviews | 2.4 | 2 | Can be chance",
      "Reviews that failed | 0% | 0% | The same",
      "Tokens for a review | 32K | 64K | 100% more",
      "Time for a review | 24 s | 24 s | –",
    ]);
    const worse = compared({
      lead: { by: 0, tied: true },
      checks: [
        check("bugs", 80, 80),
        check("falseAlarms", 2, 5),
        check("failed", 0, 20),
        check("tokens", 0, 10),
      ],
    });
    expect(section(worse, "Side by side").slice(1, 6)).toEqual([
      "Score | 80 | 88 | The same",
      "Bugs found | 80% | 80% | The same",
      "False alarms in 10 reviews | 2 | 5 | 3 more",
      "Reviews that failed | 0% | 20% | 20 points more",
      "Tokens for a review | 0 | 10 | more",
    ]);
    const tied = compared({ lead: { by: 2, tied: true } });
    expect(section(tied, "Side by side")[1]).toBe("Score | 80 | 88 | Can be chance");
  });

  it("never shows two numbers that differ as the same", () => {
    const alike = compared({ checks: [check("bugs", 90.6, 91.1), ...compared().checks.slice(1)] });
    expect(section(alike, "Side by side")[2]).toBe("Bugs found | 90.6% | 91.1% | 1 point more");
  });

  it("names the bugs that only one of them found, the gravest first", () => {
    const title = "Bugs that only one of them found";
    expect(section(compared(), title)).toEqual([
      "At least once, both found 11 bugs, and neither found 1. Claude Sonnet 5.6 alone found 1, and Claude Opus 5.6 alone 1.",
      "Severity | Bug | Pull request | Only found by",
      "High | The tax counts twice | Add the tax | Claude Opus 5.6",
      "Low | It comes late | Add the tax | Claude Sonnet 5.6",
    ]);
    expect(section(compared({ only: { base: [], next: [] } }), title)).toEqual([
      "At least once, both found 11 bugs, and neither found 1. There is none that only one of them found.",
    ]);
    const many = compared({ only: { base: [], next: Array.from({ length: 7 }, () => LOST!) } });
    expect(section(many, title)).toHaveLength(7);
    expect(section(many, title)[0]).toMatch(/These are the gravest\.$/);
    expect(section(many, "All bugs that only one of them found")).toHaveLength(8);
  });

  it("tells the kinds of pull requests and of bugs apart", () => {
    expect(section(compared(), "By kind of pull request")).toEqual([
      "Kind | Pull requests | Bugs found: Claude Sonnet 5.6 | Bugs found: Claude Opus 5.6 | False alarms in 10: Claude Sonnet 5.6 | False alarms in 10: Claude Opus 5.6 | Tokens for a review",
      "Standard | 10 | 80% (12 of 15) | 80% (12 of 15) | 2 | 2 | 32K and 32K",
    ]);
    expect(section(compared(), "By type of bug").slice(0, 2)).toEqual([
      " | Type | Claude Sonnet 5.6 | Claude Opus 5.6",
      "How grave it is | High | 100% (6 of 6) | 100% (6 of 6)",
    ]);
    // The other one had none of this kind.
    const { base, next } = compared().results!;
    const without = compared({ results: { base: { ...base, groups: [] }, next } });
    expect(section(without, "By kind of pull request")[1]).toBe(
      "Standard | 10 | – | 80% (12 of 15) | – | 2 | – and 32K",
    );
  });

  it("puts the times beside each other, for changes of the same size", () => {
    const [base, next] = [
      result(SONNET, { times: [time(0, 99), time(100, 499, { median: 50 })] }),
      result(OPUS, { times: [time(0, 99, { median: 70 })] }),
    ];
    const results = { base: base, next: next };
    expect(section(compared({ results }), "How long a review takes").slice(1)).toEqual([
      "Half of the reviews are done within | Claude Sonnet 5.6 | Claude Opus 5.6",
      "Under 100 lines | 24 s | 1 min 10 s",
      "100 to 499 lines | 50 s | –",
    ]);
  });

  it("shows how big a change each can handle, if both were tried on that", () => {
    const sizes = [size(0, 170, 14), size(8, 3980, 3)];
    const [base, next] = [SONNET, OPUS].map((one) =>
      result(one, { sizes, handles: { lines: 170, all: false } }),
    );
    expect(
      section(
        compared({ results: { base: base!, next: next! } }),
        "How big a change they can handle",
      ),
    ).toHaveLength(4);
    expect(section(compared(), "How big a change they can handle")).toBeUndefined();
  });
});

describe("old and new instructions side by side", () => {
  const verdict = (more: Partial<Data>) => answerOf(released(more));

  it("says that the new ones can replace the old ones", () => {
    const document = comparisonOf(released(), nameOf);
    expect(document.title).toBe("Instructions of 28 Dec 2026 beside instructions of 20 Dec 2026");
    expect(document.decisions[0]).toEqual({
      question: "Can the new instructions replace the old ones?",
      answer: "Yes",
      tone: "good",
      text: [
        "They reach every target.",
        "They find 91% of the bugs, and the old ones 89%.",
        "They raise 2 false alarms in 10 reviews, and the old ones 2.4.",
      ],
    });
    expect(document.decisions[1]).toMatchObject({
      answer: "The instructions",
      text: [
        "Instructions of 20 Dec 2026 and instructions of 28 Dec 2026.",
        "2 parts of the instructions changed.",
        expect.stringMatching(/^Both have reviewed 10/),
        "Left out: 2 that were only reviewed with instructions of 20 Dec 2026.",
      ],
    });
    expect(section(released(), "Side by side")).toEqual([
      " | Instructions of 20 Dec 2026 | Instructions of 28 Dec 2026 | Target | Result",
      "Score | 80 | 80 | – | No target",
      "Bugs found | 89% | 91% | At least 89% | Reached",
      "False alarms in 10 reviews | 2.4 | 2 | At most 2.4 | Reached",
      "Reviews that failed | 0% | 0% | At most 2% | Reached",
      "Tokens for a review | 31K | 32K | At most 34.1K | Reached",
      "Time for a review | 24 s | 24 s | – | No target",
    ]);
  });

  it("says no, with every target that they miss", () => {
    const lost = { ...LOST!, sure: true };
    const missed = { state: "missed" as const };
    const { answer, tone, text } = verdict({
      release: { verdict: "not_ready", lost: [lost, lost, { ...lost, sure: false }] },
      checks: [
        check("bugs", 88.9, 71, { target: 88.9, ...missed }),
        check("falseAlarms", 2.4, 5, { target: 2.4, ...missed }),
        check("failed", 0, 6.7, { target: 2, ...missed }),
        check("tokens", 31_000, 60_000, { target: 34_100, ...missed }),
      ],
    });
    expect([answer, tone]).toEqual(["No", "bad"]);
    expect(text).toEqual([
      "They never found 2 serious bugs that the old ones find every time.",
      "They find fewer bugs: 71%, and the old ones 89%.",
      "They raise more false alarms: 5 in 10 reviews, and the old ones 2.4.",
      "More reviews fail than should: 6.7%, and the target is 2%.",
      "They use more tokens: 60K for a review, and the old ones 31K. The target is 34.1K.",
    ]);
  });

  it("is open where it can be chance, with what would settle it", () => {
    const { answer, tone, text } = verdict({
      release: { verdict: "close", lost: [{ ...LOST!, sure: false }] },
      checks: [check("bugs", 88.9, 86.7, { target: 88.9, state: "close" })],
      base: reported({ repeats: 1 }),
    });
    expect([answer, tone]).toEqual(["Too close to tell", "warn"]);
    expect(text).toEqual([
      "They missed 1 serious bug that the old ones found.",
      "They find fewer bugs: 87%, and the old ones 89%.",
      "This can be chance.",
      expect.stringMatching(/^To find out, run both with three tries/),
    ]);
  });

  it("lists what changed in them", () => {
    const title = "What changed in the instructions";
    expect(section(released(), title)).toEqual([
      "The instructions of the reviewer differ, from those of 20 Dec 2026 `r1` to those of 28 Dec 2026 `r2`.",
      "Changed: prompt “Finding problems”, 2 lines added and 1 removed.",
      "Changed: how much the model gets.",
      "The judge was told the same in both.",
    ]);
    const lost = released({ changes: { reviewer: null, judge: [] } });
    expect(section(lost, title)[0]).toMatch(/The text of one of them was not kept/);
    const brief = (data: Data) => briefsOf(comparisonOf(data, nameOf))[title];
    expect([released(), lost, compared()].map(brief)).toEqual([
      "2 changes",
      "Not known",
      "Nothing",
    ]);
    const unknown = released({ base: reported({ instructions: { reviewer: [], judge: ["j1"] } }) });
    expect(section(unknown, title)[0]).toContain("from some that are not known to");
    const tool = { kind: "tool", name: "search", change: "added" } as const;
    const added = [{ ...tool, lines: { added: 9, removed: 0 } }];
    expect(section(released({ changes: { reviewer: added, judge: [] } }), title)[1]).toBe(
      "New: tool “search”.",
    );
  });
});

describe("any two evaluations", () => {
  it("can differ in both, and then it cannot say what made the difference", () => {
    const both = compared({
      about: "both",
      base: reported({ instructions: { reviewer: ["r1"], judge: ["j1"] } }),
      changes: { reviewer: null, judge: [] },
    });
    const { title, decisions } = comparisonOf(both, nameOf);
    expect(title).toBe(
      "Claude Opus 5.6, instructions of 28 Dec 2026 beside Claude Sonnet 5.6, instructions of 20 Dec 2026",
    );
    expect(decisions[0]!.text.at(-1)).toMatch(/^The model and the instructions both differ/);
    expect(decisions[1]!.answer).toBe("The model and the instructions");
  });

  it("can be the same, and then they show what chance does", () => {
    const same = compared({ about: "nothing", next: reported(), lead: { by: 3, tied: true } });
    const { title, decisions } = comparisonOf(same, nameOf);
    expect(title).toBe("Claude Sonnet 5.6 (low), twice the same");
    expect(decisions[0]).toMatchObject({ answer: "They are the same", tone: "quiet" });
    expect(decisions[1]).toMatchObject({ answer: "Nothing" });
  });

  it("cannot always be told apart, and then it says why", () => {
    const reasons = ["running", "mixed", "judge", "sizes", "few", "gaps"] as const;
    const why = reasons.map((unknown) => {
      const { answer, tone, text } = answerOf(compared({ unknown, lead: null }));
      expect([answer, tone]).toEqual(["Cannot be said", "quiet"]);
      return text.join(" ");
    });
    expect(new Set(why).size).toBe(reasons.length);
    // The numbers are there all the same, but nothing calls one better.
    const judge = compared({
      unknown: "judge",
      lead: null,
      base: reported({ judge: SONNET.model, instructions: { reviewer: ["r2"], judge: ["j9"] } }),
    });
    const numbers = section(judge, "Side by side");
    expect(numbers.slice(0, 3)).toEqual([
      "These numbers are what came out. For the reason above, they do not say who is better.",
      " | Claude Sonnet 5.6 | Claude Opus 5.6",
      "Score | 80 | 88",
    ]);
    expect(numbers.at(-1)).toBe("Time for a review | 24 s | 24 s");
    expect(comparisonOf(judge, nameOf).decisions[1]!.text).toContain(
      "The judges differ, too: Claude Sonnet 5.6 and Claude Opus 5.6.",
    );
    expect(answerOf(released({ unknown: "few", release: null })).question).toMatch(/^Can the new/);
  });

  it("can have nothing in common", () => {
    const apart = compared({
      unknown: "few",
      cases: { shared: 0, base: 12, next: 10 },
      checks: [],
      lead: null,
      results: null,
      found: { both: 0, neither: 0 },
      only: { base: [], next: [] },
    });
    const { summary, details } = comparisonOf(apart, nameOf);
    expect(summary).toEqual([]);
    expect(details.map(({ title }) => title)).toEqual(["Background"]);
  });

  it("say how much of it can be chance", () => {
    const title = "What can be chance";
    expect(section(compared(), title)).toEqual([
      "Each pull request was reviewed three times in both. Several tries of one count as their average.",
      "The two are compared on each pull request by itself, so it does not matter which of them are hard.",
      "Differences of up to 4 points in the bugs found, 0.6 false alarms in 10 reviews and 1,500 tokens for a review can be chance.",
    ]);
    const { checks } = compared();
    // Where nothing varied there is nothing to warn of.
    const still = compared({
      base: reported({ repeats: 1 }),
      checks: checks.map((one) => ({ ...one, chance: 0 })),
    });
    expect(section(still, title)).toHaveLength(2);
    expect(section(still, title)[0]).toContain("once in one and three times in the other");
  });

  it("have both settings, and a file called after the two", () => {
    expect(section(compared(), "Settings").slice(0, 3)).toEqual([
      " | Claude Sonnet 5.6 | Claude Opus 5.6",
      "Evaluation | Claude Sonnet 5.6 (low) | Claude Opus 5.6 (low)",
      "Reviewer | Claude Sonnet 5.6 (low) | Claude Opus 5.6 (low)",
    ]);
    expect(comparisonFileOf(compared(), nameOf)).toBe(
      "auto-review-claude-opus-5-6-low-28-dec-2026-beside-claude-sonnet-5-6-low-28-dec-2026",
    );
  });

  it("leave out bugs where there were none to find", () => {
    const { base, next } = compared().results!;
    const clean = compared({
      lead: null,
      results: {
        base: { ...base, score: null, bugs: share(0, 0) },
        next: { ...next, score: null, bugs: share(0, 0) },
      },
    });
    expect(section(clean, "Bugs that only one of them found")).toBeUndefined();
    expect(section(clean, "Side by side").join()).not.toMatch(/Score|Bugs found/);
  });
});
