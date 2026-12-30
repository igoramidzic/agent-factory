import type { CellState, CheckRunDetail } from "@af/admin-api";
import { expect, it } from "vitest";
import { report } from "../src/report";
import { modelsOf, readSettings } from "../src/settings";

const MODEL = "test:fast";
type Cell = CheckRunDetail["rows"][number]["cells"][number];
const runOf = (
  cells: Record<string, Partial<Cell> & { state: CellState }>,
  more: Partial<CheckRunDetail> = {},
) => {
  const tally = { works: 0, unsteady: 0, broken: 0, open: 0, skipped: 0, unknown: 0 };
  for (const { state } of Object.values(cells)) tally[state]++;
  return {
    models: [{ model: MODEL, tally }],
    rows: Object.entries(cells).map(([id, cell]) => ({
      id,
      title: id,
      area: "code",
      cells: [{ model: MODEL, newly: false, problem: null, tries: [], ...cell }],
    })),
    tools: [],
    passed: true,
    ...more,
  } as unknown as CheckRunDetail;
};
const tool = (name: string, state: CheckRunDetail["tools"][number]["state"]) => ({
  tool: name,
  group: "Jira",
  state,
  calls: 0,
  failed: 0,
  note: null,
});

it("says what is broken, and which tools did not answer", () => {
  const text = report(
    runOf(
      {
        thanks: { state: "works" },
        "read-file": { state: "broken", newly: true, problem: "read_file failed:\n  No access" },
        "jira-read": {
          state: "unsteady",
          problem: "Says “x”: Said y",
          tries: ["passed", "behavior", "passed"].map((result) => ({ result })) as Cell["tries"],
        },
        "fix-test": { state: "skipped" },
      },
      {
        passed: false,
        tools: [
          tool("jira_issue", "works"),
          tool("read_file", "fails"),
          tool("jira_users", "unused"),
          tool("web_fetch", "left"),
        ],
      },
    ),
  );
  expect(text.trim().split("\n")).toEqual([
    "test:fast: 1 work, 1 work, but not each time, 1 are broken, 1 need what this machine lacks",
    "  read-file: broken, worked in the run before. read_file failed: No access",
    "  jira-read: unsteady, passed 2 of 3 times. Says “x”: Said y",
    "Tools whose calls all failed: read_file",
    "Tools that a test chat asked for and nobody called: jira_users",
    "1 of the 3 tools that the agent was to use answered.",
    "Not everything works.",
  ]);
});

it("says that all works, or that it is not known yet", () => {
  expect(report(runOf({ thanks: { state: "works" } }))).toContain(
    "Everything that was tested works.",
  );
  const cut = report(runOf({ thanks: { state: "works" }, x: { state: "open" } }, { passed: null }));
  expect(cut).toContain("1 work, 1 are not over");
  expect(cut).not.toContain("x: open");
  expect(cut).toContain("It ended early. The admin app can go on with it.");
});

it("offers the models of the chats, first the one that they begin with", () => {
  const settings = readSettings({
    DATABASE_URL: "postgres://localhost/x",
    AF_AVAILABLE_MODELS: "a:one,b:two",
    AF_DEFAULT_MODEL: "b:two",
    AF_CHAT_CHECKS_MAX: "",
  });
  expect(modelsOf(settings)).toEqual(["b:two", "a:one"]);
  expect(settings).toMatchObject({
    AF_CHAT_CHECKS_MAX: 4,
    AF_CHAT_CHECKS_DB_SCHEMA: "chat_checks",
  });
});
