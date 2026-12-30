/** What the server says of test chats, for the tests of their pages. */

import type {
  CheckRunDetail,
  CheckRunRow,
  CheckSetup,
  CheckTally,
  CheckTrial,
} from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import { ago, HOUR, MINUTE } from "./answers";

export const FAST = "test:fast";
export const SLOW = "test:slow";

export const tally = (more: Partial<CheckTally> = {}): CheckTally => ({
  works: 0,
  unsteady: 0,
  broken: 0,
  open: 0,
  skipped: 0,
  unknown: 0,
  ...more,
});

export const checkRow = (more: Partial<Json<CheckRunRow>> = {}): Json<CheckRunRow> => ({
  id: "r1",
  name: "Before the change",
  startedBy: "Ada",
  createdAt: ago(2 * HOUR),
  state: "finished",
  stopped: null,
  tries: 3,
  everyTry: false,
  revision: "abc1234",
  lastAt: ago(HOUR),
  used: 1_250_000,
  models: [{ model: FAST, tally: tally({ works: 2 }) }],
  tests: 2,
  passed: true,
  ...more,
});

type Row = Json<CheckRunDetail>["rows"][number];
type Cell = Row["cells"][number];
export const tryOf = (more: Partial<Cell["tries"][number]> = {}): Cell["tries"][number] => ({
  id: "t1",
  repeat: 1,
  status: "done",
  reason: null,
  result: "passed",
  ...more,
});
export const cellOf = (more: Partial<Cell> = {}): Cell => ({
  model: FAST,
  state: "works",
  newly: false,
  problem: null,
  tries: [tryOf()],
  ...more,
});
export const testRow = (more: Partial<Row> = {}): Row => ({
  id: "read-file",
  title: "Answers from a file",
  area: "code",
  cells: [cellOf()],
  ...more,
});

export const checkDetail = (more: Partial<Json<CheckRunDetail>> = {}): Json<CheckRunDetail> => ({
  ...checkRow(),
  rows: [testRow(), testRow({ id: "jira-read", title: "Reads an issue", area: "jira" })],
  tools: [
    { tool: "read_file", group: "Reading code", state: "works", calls: 3, failed: 1, note: null },
  ],
  seconds: 65,
  ...more,
});

export const checkSetup = (more: Partial<Json<CheckSetup>> = {}): Json<CheckSetup> => ({
  models: [FAST, SLOW],
  usual: FAST,
  areas: [
    { id: "code", name: "Reading code" },
    { id: "jira", name: "Jira" },
  ],
  tests: [
    {
      id: "read-file",
      title: "Answers from a file",
      area: "code",
      needs: [],
      checks: ["Uses read_file"],
    },
    {
      id: "search-code",
      title: "Finds the place",
      area: "code",
      needs: ["a sandbox"],
      checks: ["Uses search_code", "Says “here”"],
    },
    { id: "jira-read", title: "Reads an issue", area: "jira", needs: [], checks: ["Uses jira"] },
  ],
  ...more,
});

export const checkTrial = (more: Partial<Json<CheckTrial>> = {}): Json<CheckTrial> => ({
  id: "t1",
  run: { id: "r1", name: "Before the change", createdAt: ago(2 * HOUR) },
  test: { id: "read-file", title: "Answers from a file", area: "code", steps: [{ say: "Hello" }] },
  model: FAST,
  repeat: 1,
  status: "done",
  reason: null,
  result: "passed",
  checks: [{ text: "Uses read_file", problem: null, strict: false }],
  errors: [],
  evidence: {
    turns: [
      {
        said: "What does it cost?",
        answer: "4.95",
        error: null,
        cites: [],
        offers: [],
        seconds: 8,
      },
    ],
    calls: [
      {
        tool: "read_file",
        turn: 1,
        input: { path: "a.js" },
        output: "const a = 1;",
        failed: false,
      },
    ],
    commands: [],
    draft: [],
    pushed: [],
    requests: [],
    replies: [],
    issues: [],
    changedIssues: [],
    memories: [],
    skills: [],
    documents: [],
  },
  startedAt: ago(90 * MINUTE),
  seconds: 12,
  tokens: 9000,
  siblings: [tryOf()],
  ...more,
});
