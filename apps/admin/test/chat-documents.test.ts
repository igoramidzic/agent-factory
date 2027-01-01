import { describe, expect, it } from "vitest";
import { chatComparisonFileOf, chatComparisonOf } from "../src/web/lib/chat-evaluations/comparison";
import { chatDocumentOf, chatFileOf } from "../src/web/lib/chat-evaluations/report";
import type { ReportDocument } from "../src/web/lib/evaluations/document";
import { markdownOf as written } from "../src/web/lib/evaluations/markdown";
import {
  chatReport,
  compared,
  FAST,
  judged,
  measured,
  misses,
  reported,
  score,
  SLOW,
  tally,
} from "./chat-answers";

/** With plain spaces. */
const markdownOf = (document: ReportDocument) => written(document).replaceAll("\u00a0", " ");
const decision = ({ decisions }: ReportDocument, question: RegExp) => {
  const { answer, tone, text } = decisions.find((one) => question.test(one.question))!;
  return { answer, tone, text: text.join(" ") };
};
const WORKS = /everything work/;
const WELL = /handle long chats\?/;
const TRUST = /trusted/;
const BETTER = /better/;
const DIFFERS = /not the same/;

describe("the report on an evaluation of the chats", () => {
  it("says whether everything works, how well long chats go and who says so", () => {
    const document = chatDocumentOf(chatReport());
    expect(document.about).toBe(
      "Evaluation “Before the change” of 30 Dec 2026, on 57 short and 14 long chats.",
    );
    expect(decision(document, WORKS)).toEqual({
      answer: "No",
      tone: "bad",
      text: "1 short chat is broken. 56 short chats work. 1 of these did not work each time, which can be chance. 1 tool never gave an answer.",
    });
    expect(decision(document, WELL).text).toBe(
      "1 of 2 chats had nothing wrong in it. One thing that does not hold is enough to count as not right. Of all that had to hold, 90% did. With other chats like these, it would mostly get between 22% and 78% right. 1 grade waits for a person and does not count yet.",
    );
    expect(decision(document, TRUST)).toMatchObject({
      answer: "It is right about 85% of known grades",
    });
    expect(chatFileOf(reported())).toBe("chats-gemini-4-hydrogen-30-dec-2026");
  });

  it("is a file that says all of it", () => {
    const file = markdownOf(chatDocumentOf(chatReport()));
    for (const line of [
      "# Chats with Gemini 4 Hydrogen",
      "| Time for an answer | 21 s (with 8 messages in a chat) |",
      "| Rule 1 (2 of 3) | Mends the shipping price | Reason 1 |",
      "| Answers from a file | Broken, and worked before | read_file failed: No access |",
      "- Every call failed: `jira_issue`.",
      "- Nobody called: `jira_users`.",
      "- No test chat asks for `web_fetch`. It is off here.",
      "| Commit of the app | `abc1234` |",
      "None. Every test chat came to a result.",
    ])
      expect(file).toContain(line);
  });

  it("puts what is broken first where there are no long chats", () => {
    const document = chatDocumentOf(
      chatReport({
        evaluation: reported({
          chats: { short: 57, long: 0 },
          person: null,
          judge: null,
          tries: 3,
        }),
        long: null,
        judge: null,
      }),
    );
    expect(decision(document, WELL)).toMatchObject({ answer: "Not tested" });
    expect(document.decisions).toHaveLength(2);
    expect(document.summary.map(({ title }) => title)).toEqual([
      "Short chats that are broken or not steady",
    ]);
    expect(document.about).toContain("three times each");
  });

  it("says when everything works, or when that cannot be said", () => {
    const { short } = chatReport();
    const fine = { ...short!, tally: tally({ works: 57 }), passed: true, wrong: [], tools: [] };
    const document = chatDocumentOf(chatReport({ short: fine }));
    expect(decision(document, WORKS)).toMatchObject({ answer: "Yes", tone: "good" });
    expect(markdownOf(document)).toContain("None. Every short chat worked at once, each time.");
    const partly = { ...fine, tally: tally({ works: 50, unknown: 5, skipped: 2 }), passed: false };
    expect(decision(chatDocumentOf(chatReport({ short: partly })), WORKS)).toMatchObject({
      answer: "Cannot be said",
      text: "50 short chats work. 2 short chats were left out, because something it takes is missing here. 5 short chats came to no result.",
    });
    const only = chatDocumentOf(
      chatReport({ short: null, evaluation: reported({ chats: { short: 0, long: 14 } }) }),
    );
    expect(decision(only, WORKS)).toMatchObject({ answer: "Not tested" });
  });

  it("says that it is not over, and what kept some from a result", () => {
    const document = chatDocumentOf(
      chatReport({
        evaluation: reported({ state: "running" }),
        obstacles: [
          { reason: "provider", chats: 2 },
          { reason: "person", chats: 1 },
        ],
      }),
    );
    expect(decision(document, WELL).text).toMatch(/^Not all test chats are over yet\./);
    const missing = document.details[0]!.sections.at(-1)!;
    expect(missing.brief).toBe("3 chats");
    const none = chatDocumentOf(chatReport({ long: null, judge: null }));
    expect(decision(none, WELL).text).toBe("None of its long chats is graded yet.");
  });

  it("shows only what mostly went wrong on the first page", () => {
    const { long } = chatReport();
    const many = chatDocumentOf(chatReport({ long: { ...long!, missed: misses(8), recast: 2 } }));
    const [, first] = many.summary;
    expect(first!.title).toBe("What mostly went wrong");
    expect(first!.parts[0]).toHaveProperty("table.rows.length", 5);
    expect(many.details[0]!.sections[1]).toMatchObject({ brief: "8 requirements" });
    expect(markdownOf(many)).toContain("It did not keep to that 2 times.");
    const none = chatDocumentOf(
      chatReport({
        long: {
          ...long!,
          missed: [],
          recast: 1,
          pace: null,
          score: score({ steady: { count: 1, of: 2 }, unclear: 2 }),
        },
      }),
    );
    const file = markdownOf(none);
    expect(file).toContain("Nothing. All that had to hold in the long chats did.");
    expect(file).toContain("| Right in every try | 50% (1 of 2 test chats) |");
    expect(file).toContain("2 grades wait for a person and do not count yet.");
    expect(file).toContain("It did not keep to that once.");
  });

  it("says how far the judge can be trusted", () => {
    const trust = (judge: object) =>
      decision(chatDocumentOf(chatReport({ judge: { ...chatReport().judge!, ...judge } })), TRUST);
    expect(trust({ tested: null })).toMatchObject({ answer: "Not checked yet", tone: "warn" });
    expect(trust({ sample: { size: 20, of: 8, count: 7 } })).toMatchObject({
      answer: "People agreed with 7 of 8 grades",
      text: expect.stringContaining("it got both right in 7.") as string,
    });
    expect(trust({ itself: true, tested: judged }).text).toContain("it graded its own chats");
    const checked = markdownOf(
      chatDocumentOf(
        chatReport({
          judge: { model: SLOW, itself: true, tested: null, sample: { size: 0, of: 0, count: 0 } },
        }),
      ),
    );
    expect(checked).toContain("There is no grade to check by hand.");
  });
});

describe("the comparison of two evaluations of the chats", () => {
  it("names the better one, and what it costs", () => {
    const document = chatComparisonOf(compared());
    expect(document.title).toBe("Claude Opus 5.6 beside Gemini 4 Hydrogen");
    expect(decision(document, BETTER)).toEqual({
      answer: "Claude Opus 5.6",
      tone: undefined,
      text: "It gets 71% of the chats right, and the other one 43%. Of all that had to hold, 96% did, and with the other one 90%. Claude Opus 5.6 uses 50% fewer tokens. Gemini 4 Hydrogen answers in 33% less time.",
    });
    expect(decision(document, DIFFERS)).toMatchObject({ answer: "The model" });
    const file = markdownOf(document);
    expect(file).toContain("| Chats done right | 43% | 71% | 28 points more |");
    expect(file).toContain("| Time for an answer | 20 s | 30 s | 50% more |");
    expect(file).toContain(
      "| Mends the shipping price | Long | Claude Opus 5.6 | 0 of 1 | 1 of 1 |",
    );
    expect(file).toContain("Differences of up to 9 points in chats done right");
    expect(chatComparisonFileOf(compared())).toBe(
      "chats-claude-opus-5-6-31-dec-2026-beside-chats-gemini-4-hydrogen-30-dec-2026",
    );
  });

  it("goes by all that had to hold where the chats done right are too close", () => {
    const document = chatComparisonOf(
      compared({
        differs: ["model", "app"],
        measures: [
          measured("right", 50, 57, { tied: true }),
          measured("met", 96, 90),
          measured("seconds", 20, 20, { tied: true }),
          measured("tokens", 400, 390),
        ],
      }),
    );
    expect(decision(document, BETTER)).toMatchObject({
      answer: "Gemini 4 Hydrogen",
      text: expect.stringContaining("cannot say which of them made the difference") as string,
    });
    const file = markdownOf(document);
    expect(file).toContain("| Chats done right | 50% | 57% | Can be chance |");
    expect(file).toContain("| Requirements met | 96% | 90% | 6 points less |");
    expect(file).toContain("| Time for an answer | 20 s | 20 s | The same |");
  });

  const tied = {
    measures: [
      measured("right", 50, 57, { tied: true, chance: null }),
      measured("met", 90, 91, { tied: true, chance: null }),
      measured("seconds", 20, 20, { tied: true, chance: null }),
      measured("tokens", 400, 400, { tied: true, chance: null }),
    ],
  };
  it("says when chance alone could be the difference", () => {
    expect(decision(chatComparisonOf(compared(tied)), BETTER)).toMatchObject({
      answer: "Too close to tell",
      text: "They get 50% and 57% of the chats right. With so few chats, chance can make that difference. To find out, run both with three tries for each test chat. Here one try is all that both have.",
    });
    const twice = { base: reported({ tries: 2 }), next: reported({ tries: 3, model: SLOW }) };
    const document = chatComparisonOf(compared({ ...tied, ...twice }));
    expect(decision(document, BETTER).text).toContain("Here there were two.");
    expect(markdownOf(document)).toContain("twice in one and three times in the other");
  });

  it("says when both are the same", () => {
    const document = chatComparisonOf(
      compared({
        ...tied,
        differs: [],
        next: reported({ id: "r2" }),
        only: { base: [], next: [] },
      }),
    );
    expect(document.title).toBe("The newer one beside the older one");
    expect(decision(document, BETTER)).toMatchObject({
      answer: "They are the same",
      tone: "quiet",
    });
    expect(decision(document, DIFFERS)).toMatchObject({ answer: "Nothing" });
    expect(markdownOf(document)).toContain("There is none that only one of them did.");
  });

  it("tells the two apart by whatever is not the same", () => {
    const named = chatComparisonOf(
      compared({ differs: ["app"], next: reported({ name: "After it", revision: "def5678" }) }),
    );
    expect(named.title).toBe("After it beside Before the change");
    expect(decision(named, DIFFERS).text).toContain(
      "The app was at commit `abc1234` and `def5678`.",
    );
    const dirty = reported({ revision: "abc1234+" });
    const changed = chatComparisonOf(compared({ differs: ["app"], base: dirty, next: dirty }));
    expect(decision(changed, DIFFERS).text).toMatch(/^Both had changes that were not committed/);
    const served = chatComparisonOf(
      compared({ next: reported({ model: FAST.replace("google", "vertex") }) }),
    );
    expect(served.title).toBe(`vertex:gemini-4-hydrogen beside ${FAST}`);
  });

  it("says why the long chats cannot tell", () => {
    for (const [unknown, text] of [
      ["running", /not all test chats/i],
      ["graded", /a different model/],
      ["few", /at least five/],
      ["gaps", /have no result/],
    ] as const)
      expect(decision(chatComparisonOf(compared({ unknown })), BETTER)).toMatchObject({
        answer: "Cannot be said",
        text: expect.stringMatching(text) as string,
      });
    const short = chatComparisonOf(
      compared({ unknown: "few", measures: [], scores: null, shared: { short: 57, long: 0 } }),
    );
    expect(short.summary.map(({ title }) => title)).toEqual([
      "Test chats that only one of them did right",
    ]);
  });
});
