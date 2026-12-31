import type { ChatEvaluationDetail, ChatStanding } from "@af/admin-api";
import { expect, it } from "vitest";
import { report } from "../src/report";
import { modelsOf, readSettings } from "../src/settings";

type Row = ChatEvaluationDetail["rows"][number];
const detailOf = (
  rows: Record<string, Partial<Row> & { state: ChatStanding }>,
  more: Partial<ChatEvaluationDetail> = {},
) =>
  ({
    model: "test:fast",
    judge: "test:judge",
    rows: Object.entries(rows).map(([id, row]) => ({
      id,
      title: id,
      area: "code",
      long: false,
      newly: false,
      problem: null,
      tries: [],
      ...row,
    })),
    tools: [],
    short: { passed: true },
    long: null,
    judged: null,
    ...more,
  }) as unknown as ChatEvaluationDetail;
const tool = (name: string, state: ChatEvaluationDetail["tools"][number]["state"]) => ({
  tool: name,
  group: "Jira",
  state,
  calls: 0,
  failed: 0,
  note: null,
});
const triesOf = (...right: boolean[]) => right.map((right) => ({ right })) as Row["tries"];
const linesOf = (evaluation: ChatEvaluationDetail) => report(evaluation).trim().split("\n");

it("says what is broken, and which tools did not answer", () => {
  const evaluation = detailOf(
    {
      thanks: { state: "works" },
      "read-file": { state: "broken", newly: true, problem: "read_file failed:\n  No access" },
      "jira-read": {
        state: "unsteady",
        problem: "Says “x”: Said y",
        tries: triesOf(true, false, true),
      },
      "fix-test": { state: "skipped" },
    },
    {
      short: { passed: false } as ChatEvaluationDetail["short"],
      tools: [
        tool("jira_issue", "works"),
        tool("read_file", "fails"),
        tool("jira_users", "unused"),
        tool("web_fetch", "left"),
      ],
    },
  );
  expect(linesOf(evaluation)).toEqual([
    "Short chats with test:fast: 1 works, 1 works, but not each time, 1 is broken, 1 needs what this machine lacks",
    "  read-file: broken, worked in the evaluation before. read_file failed: No access",
    "  jira-read: unsteady, right 2 of 3 times. Says “x”: Said y",
    "Tools whose calls all failed: read_file",
    "Tools that a test chat asked for and nobody called: jira_users",
    "1 of the 3 tools that the agent was to use answered.",
    "Not everything works.",
  ]);
});

it("says that all works, or that it is not known yet", () => {
  expect(report(detailOf({ thanks: { state: "works" } }))).toContain(
    "Everything that was tested works.",
  );
  const cut = report(
    detailOf(
      { thanks: { state: "works" }, x: { state: "open" } },
      {
        state: "stopped",
        stopped: "limit",
        short: { passed: null } as ChatEvaluationDetail["short"],
      },
    ),
  );
  expect(cut).toContain("1 works, 1 is not over");
  expect(cut).not.toContain("x: open");
  expect(cut).toContain(
    "It ended early, because the account of a model’s provider has used up what it may. The admin app can go on with it.",
  );
});

it("says how many long chats were done right, and what waits for a person", () => {
  const score = {
    right: { value: 50, low: 12, high: 88 },
    met: { count: 9, of: 10 },
    qualities: [{ quality: "truth", name: "Says only what is so", count: 3, of: 4, unclear: 2 }],
    unclear: 2,
  };
  const evaluation = detailOf(
    {
      "long-a": { state: "works", long: true },
      "long-b": { state: "broken", long: true, problem: "Names it: It did not" },
    },
    { short: null, long: { tests: 2, score } as unknown as ChatEvaluationDetail["long"] },
  );
  expect(linesOf(evaluation)).toEqual([
    "Long chats with test:fast: 1 was done right, 1 was not done right",
    "  long-b: broken. Names it: It did not",
    "Chats done right: 50% (12% to 88%). Requirements met: 9 of 10.",
    "  Says only what is so: 3 of 4",
    "2 could not be decided and wait for you in the admin app, under Grading.",
  ]);
});

it("says how often a judge was right", () => {
  const judged = {
    pairs: { count: 0, of: 1 },
    good: { count: 1, of: 1 },
    bad: { count: 0, of: 1 },
    unclear: 0,
    rows: [{ id: "claims", good: [{ verdict: "met" }], bad: [{ verdict: "met" }] }],
  } as unknown as ChatEvaluationDetail["judged"];
  expect(linesOf(detailOf({}, { judged }))).toEqual([
    "test:judge graded both chats right in 0 of 1 pairs.",
    "It saw 1 of 1 that hold and 0 of 1 that do not, and left 0 open.",
    "  claims, which does not hold: met",
  ]);
  const ended = linesOf(detailOf({}, { judged, state: "stopped", stopped: "key" }));
  expect(ended.at(-1)).toContain("a model’s provider refused the key");
});

it("offers the models of the chats, first the one that they begin with", () => {
  const settings = readSettings({
    DATABASE_URL: "postgres://localhost/x",
    AF_AVAILABLE_MODELS: "a:one,b:two",
    AF_CLAUDE_CODE_MODELS: "claude-opus-5-6",
    AF_DEFAULT_MODEL: "b:two",
    AF_CHAT_EVALUATOR_MAX: "",
  });
  expect(modelsOf(settings)).toEqual(["b:two", "a:one", "claude-code:claude-opus-5-6"]);
  expect(settings).toMatchObject({
    AF_CHAT_EVALUATOR_MAX: 4,
    AF_CHAT_EVALUATOR_DB_SCHEMA: "chat_evaluator",
  });
});
