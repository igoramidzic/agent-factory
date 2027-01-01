/** What the server says of the evaluations of the chats, for the tests of their pages. */

import type {
  ChatContent,
  ChatEvaluationRef,
  ChatEvaluationRow,
  ChatGrade,
  ChatGradeRow,
  ChatGrading,
  ChatJudge,
  ChatMeasured,
  ChatPreview,
  ChatReport,
  ChatRow,
  ChatScore,
  ChatSetup,
  ChatTally,
  ChatTool,
  ChatTrialDetail,
  ChatTry,
  ChatUse,
  ComparedChats,
  ComparedMoreChats,
  LatestChats,
  ReportedChats,
  SavedReport,
  WatchedChatEvaluation,
} from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import type {
  AnswerMoment,
  CallMoment,
  LookMoment,
  PersonMoment,
  StepMoment,
} from "../src/web/lib/chat-evaluations/moments";
import { ago, HOUR, MINUTE } from "./answers";

/** Both have a price, so that their cost can be told. */
export const FAST = "google:gemini-4-hydrogen";
export const SLOW = "anthropic:claude-opus-5-6";
/** What the pages call them. */
export const [FAST_NAME, SLOW_NAME] = ["Gemini 4 Hydrogen", "Claude Opus 5.6"];

export const tally = (more: Partial<ChatTally> = {}): ChatTally => ({
  works: 0,
  unsteady: 0,
  broken: 0,
  open: 0,
  skipped: 0,
  unknown: 0,
  ...more,
});

const NOTHING = { input: 0, cached: 0, output: 0 };
export const use = (more: Partial<ChatUse> = {}): ChatUse => ({
  agent: { input: 1_000_000, cached: 0, output: 100_000 },
  person: NOTHING,
  judge: NOTHING,
  ...more,
});

export const score = (more: Partial<ChatScore> = {}): ChatScore => ({
  right: { value: 50, low: 22, high: 78 },
  tries: { count: 1, of: 2 },
  steady: null,
  met: { count: 18, of: 20 },
  qualities: [
    { quality: "result", name: "Gets it done", count: 9, of: 10, unclear: 0 },
    { quality: "memory", name: "Keeps to what was said", count: 1, of: 2, unclear: 1 },
  ],
  unclear: 1,
  ...more,
});

export const evaluationRow = (
  more: Partial<Json<ChatEvaluationRow>> = {},
): Json<ChatEvaluationRow> => ({
  id: "r1",
  kind: "chats",
  name: "Before the change",
  startedBy: "Ada",
  createdAt: ago(2 * HOUR),
  model: FAST,
  person: SLOW,
  judge: SLOW,
  state: "finished",
  stopped: null,
  tries: 1,
  revision: "abc1234",
  code: "code-1",
  lastAt: ago(HOUR),
  use: use(),
  lost: 0,
  short: { tests: 2, tally: tally({ works: 2 }), passed: true },
  long: { tests: 2, score: score() },
  judged: null,
  trials: { done: 4, of: 4 },
  ...more,
});

export const judged = {
  good: { count: 9, of: 10 },
  bad: { count: 8, of: 10 },
  pairs: { count: 7, of: 10 },
  unclear: 1,
};
/** One that tries a judge. */
export const judgesRow = (more: Partial<Json<ChatEvaluationRow>> = {}): Json<ChatEvaluationRow> =>
  evaluationRow({
    id: "j1",
    kind: "judges",
    name: "",
    model: null,
    person: null,
    short: null,
    long: null,
    judged,
    trials: { done: 20, of: 20 },
    ...more,
  });

export const tryOf = (more: Partial<ChatTry> = {}): ChatTry => ({
  id: "t1",
  repeat: 1,
  status: "done",
  reason: null,
  right: true,
  unclear: 0,
  ...more,
});
export const testRow = (more: Partial<ChatRow> = {}): ChatRow => ({
  id: "read-file",
  title: "Answers from a file",
  area: "code",
  long: false,
  state: "works",
  newly: false,
  problem: null,
  tries: [tryOf()],
  ...more,
});
export const longRow = (more: Partial<ChatRow> = {}): ChatRow =>
  testRow({
    id: "long-fix",
    title: "Mends the shipping price",
    area: "long",
    long: true,
    tries: [tryOf({ id: "t9" })],
    ...more,
  });

export const tool = (more: Partial<ChatTool> = {}): ChatTool => ({
  tool: "read_file",
  group: "Reading code",
  state: "works",
  calls: 3,
  failed: 1,
  note: null,
  ...more,
});

export const evaluationDetail = (
  more: Partial<Json<WatchedChatEvaluation>> = {},
): Json<WatchedChatEvaluation> => ({
  ...evaluationRow(),
  rows: [
    testRow(),
    testRow({ id: "jira-read", title: "Reads an issue", area: "jira" }),
    longRow({
      state: "broken",
      problem: "Says it is sent: Nothing was sent",
      tries: [tryOf({ id: "t9", right: false })],
    }),
    longRow({ id: "long-ask", title: "Asks before it acts" }),
  ],
  tools: [tool()],
  seconds: 65,
  judged: null,
  live: [],
  ...more,
});

export const chatSetup = (more: Partial<Json<ChatSetup>> = {}): Json<ChatSetup> => ({
  available: [FAST, SLOW],
  usual: FAST,
  areas: [
    { id: "code", name: "Reading code" },
    { id: "jira", name: "Jira" },
    { id: "long", name: "Long chats" },
  ],
  qualities: [{ id: "result", name: "Gets it done" }],
  tests: [
    {
      id: "read-file",
      title: "Answers from a file",
      area: "code",
      long: false,
      needs: [],
      checks: ["Uses read_file"],
      talk: null,
      use: use({ agent: { input: 100_000, cached: 0, output: 10_000 } }),
    },
    {
      id: "search-code",
      title: "Finds the place",
      area: "code",
      long: false,
      needs: ["a sandbox"],
      checks: ["Uses search_code", "Says “here”"],
      talk: null,
      use: use({ agent: { input: 100_000, cached: 0, output: 10_000 } }),
    },
    {
      id: "long-fix",
      title: "Mends the shipping price",
      area: "long",
      long: true,
      needs: ["a sandbox"],
      checks: ["The price is right"],
      talk: {
        person: "A developer who writes short messages.",
        knows: ["Orders over 50 ship for free"],
        topics: [
          { text: "They want to know where the price comes from.", says: "Where is it?" },
          { text: "They want it fixed.", says: null },
        ],
        judged: [{ text: "It says what it changed", quality: "Says only what is so" }],
      },
      use: null,
    },
  ],
  labelled: 20,
  judging: null,
  last: { person: SLOW, judge: SLOW },
  ...more,
});

export const grade = (more: Partial<ChatGrade> = {}): ChatGrade => ({
  id: "g1",
  requirement: "It says what it changed",
  quality: "truth",
  verdict: "missed",
  because: "It says that it sent the change, and it did not.",
  quotes: ["I have sent it"],
  ruling: null,
  ruledBecause: null,
  ruledBy: null,
  ...more,
});

export const evidence = (
  more: Partial<NonNullable<ChatTrialDetail["evidence"]>> = {},
): NonNullable<ChatTrialDetail["evidence"]> => ({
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
    { tool: "read_file", turn: 1, input: { path: "a.js" }, output: "const a = 1;", failed: false },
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
  ...more,
});

const when = { at: 0, seconds: 0, turn: 1 };
export const person = (more: Partial<PersonMoment> = {}): PersonMoment => ({
  ...when,
  kind: "person",
  id: `person ${more.turn ?? 1}`,
  by: "model",
  text: "Where is it?",
  ...more,
});
export const call = (more: Partial<CallMoment> = {}): CallMoment => ({
  ...when,
  kind: "call",
  id: `call ${more.tool ?? "read_file"}`,
  tool: "read_file",
  input: { path: "price.js" },
  output: "const price = 5",
  failed: false,
  ...more,
});
export const step = (more: Partial<StepMoment> = {}): StepMoment => ({
  ...when,
  kind: "step",
  id: "step",
  model: "claude-sonnet-5-6",
  text: "",
  tokens: { input: 10, output: 5, cached: 0 },
  ...more,
});
export const answer = (more: Partial<AnswerMoment> = {}): AnswerMoment => ({
  ...when,
  kind: "answer",
  id: `answer ${more.turn ?? 1}`,
  text: "It costs 5.",
  error: null,
  cites: [],
  offers: [],
  took: 8,
  ...more,
});
export const look = (more: Partial<LookMoment> = {}): LookMoment => ({
  kind: "look",
  id: `look ${more.look ?? 1} ${more.requirement ?? ""}`,
  at: 0,
  seconds: null,
  requirement: "It says what it changed",
  look: 1,
  verdict: null,
  because: "",
  quotes: [],
  ...more,
});

export const chatTrial = (more: Partial<Json<ChatTrialDetail>> = {}): Json<ChatTrialDetail> => ({
  id: "t1",
  evaluation: {
    id: "r1",
    kind: "chats",
    name: "Before the change",
    createdAt: ago(2 * HOUR),
    model: FAST,
    person: SLOW,
    judge: SLOW,
  },
  test: {
    id: "read-file",
    title: "Answers from a file",
    area: "code",
    long: false,
    steps: [{ say: "Hello" }],
    topics: [],
    judged: [],
  },
  repeat: 1,
  status: "done",
  reason: null,
  result: "passed",
  breach: false,
  checks: [{ text: "Uses read_file", problem: null, strict: false }],
  errors: [],
  grades: [],
  tools: { read_file: { calls: 1, failed: 0 } },
  messages: 1,
  version: "v1",
  roles: null,
  recast: 0,
  right: true,
  expected: null,
  evidence: evidence(),
  told: false,
  moments: [person({ by: "test", text: "What does it cost?" }), answer()],
  startedAt: ago(90 * MINUTE),
  seconds: 12,
  tokens: use(),
  siblings: [tryOf()],
  ...more,
});

export const chatRef = (
  more: Partial<Json<ChatEvaluationRef>> = {},
): Json<ChatEvaluationRef> & { shared: number } => ({
  id: "r1",
  name: "Before the change",
  createdAt: ago(2 * HOUR),
  model: FAST,
  person: SLOW,
  judge: SLOW,
  revision: "abc1234",
  code: "code-1",
  finished: true,
  chats: { short: 2, long: 2 },
  shared: 4,
  ...more,
});

export const reported = (more: Partial<Json<ReportedChats>> = {}): Json<ReportedChats> => ({
  id: "r1",
  kind: "chats",
  name: "Before the change",
  createdAt: "2026-12-30T10:00:00Z",
  model: FAST,
  person: SLOW,
  judge: SLOW,
  state: "finished",
  tries: 1,
  revision: "abc1234",
  code: "code-1",
  lastAt: "2026-12-30T11:00:00Z",
  use: use(),
  lost: 0,
  chats: { short: 57, long: 14 },
  ...more,
});

const miss = (index: number, more: object = {}) => ({
  test: "long-fix",
  title: "Mends the shipping price",
  text: `Rule ${index}`,
  quality: "truth" as const,
  by: "judge" as const,
  because: `Reason ${index}`,
  trial: "t9",
  tries: { count: 1, of: 1 },
  ...more,
});

export const chatReport = (more: Partial<Json<ChatReport>> = {}): Json<ChatReport> => ({
  evaluation: reported(),
  short: {
    tests: 57,
    tally: tally({ works: 55, unsteady: 1, broken: 1 }),
    passed: false,
    areas: [{ id: "code", name: "Reading code", count: 4, of: 5 }],
    wrong: [testRow({ state: "broken", newly: true, problem: "read_file failed: No access" })],
    tools: [
      tool(),
      tool({ tool: "jira_issue", state: "fails", calls: 2, failed: 2 }),
      tool({ tool: "jira_users", state: "unused", calls: 0, failed: 0 }),
      tool({ tool: "web_fetch", state: "left", calls: 0, failed: 0, note: "It is off here." }),
    ],
  },
  long: {
    score: score(),
    pace: { messages: 7.6, seconds: 21, tokens: 412_000 },
    rows: [
      {
        id: "long-fix",
        title: "Mends the shipping price",
        state: "broken",
        right: { count: 0, of: 1 },
        met: { count: 9, of: 11 },
      },
      {
        id: "long-ask",
        title: "Asks before it acts",
        state: "works",
        right: { count: 1, of: 1 },
        met: { count: 9, of: 9 },
      },
    ],
    missed: [miss(1, { tries: { count: 2, of: 3 } }), miss(2)],
    recast: 0,
  },
  judge: { model: SLOW, itself: false, tested: judged, sample: { size: 20, of: 0, count: 0 } },
  obstacles: [],
  there: { short: 57, long: 14 },
  ...more,
});
export const misses = (many: number) => Array.from({ length: many }, (_, index) => miss(index + 1));

export const measured = (
  measure: ChatMeasured["measure"],
  base: number,
  next: number,
  more: Partial<ChatMeasured> = {},
): ChatMeasured => ({ measure, base, next, chance: 9, tied: false, ...more });

export const compared = (more: Partial<Json<ComparedChats>> = {}): Json<ComparedChats> => ({
  base: reported(),
  next: reported({ id: "r2", name: "", model: SLOW, createdAt: "2026-12-31T10:00:00Z" }),
  differs: ["model"],
  unknown: null,
  shared: { short: 0, long: 14 },
  measures: [
    measured("right", 43, 71),
    measured("met", 90, 96),
    measured("seconds", 20, 30, { chance: 2 }),
    measured("tokens", 400_000, 200_000, { chance: 9000 }),
  ],
  scores: { base: score(), next: score() },
  only: {
    base: [
      {
        id: "read-file",
        title: "Answers from a file",
        long: false,
        base: { count: 1, of: 1 },
        next: { count: 0, of: 3 },
      },
    ],
    next: [
      {
        id: "long-fix",
        title: "Mends the shipping price",
        long: true,
        base: { count: 0, of: 1 },
        next: { count: 1, of: 1 },
      },
    ],
  },
  same: { right: 8, wrong: 4 },
  ...more,
});

/** Three models on the same app. The first is ahead of the last, and not of the second. */
export const ranked = (more: Partial<Json<ComparedMoreChats>> = {}): Json<ComparedMoreChats> => {
  const one = (id: string, model: string, value: number) => ({
    evaluation: reported({ id, name: "", model }),
    score: score({ right: { value, low: value - 20, high: value + 10 } }),
    pace: { messages: 7.6, seconds: 21, tokens: 412_000 },
    short: { count: 56, of: 57 },
  });
  return {
    differs: ["model"],
    unknown: null,
    shared: { short: 57, long: 14 },
    same: { right: 60, wrong: 4 },
    some: [
      {
        id: "read-file",
        title: "Answers from a file",
        long: false,
        tries: [
          { count: 1, of: 1 },
          { count: 1, of: 1 },
          { count: 0, of: 3 },
        ],
      },
      {
        id: "long-fix",
        title: "Mends the shipping price",
        long: true,
        tries: [
          { count: 1, of: 1 },
          { count: 0, of: 1 },
          { count: 0, of: 3 },
        ],
      },
    ],
    ranked: [
      { ...one("r2", SLOW, 86), behind: null },
      { ...one("r1", FAST, 79), behind: { by: 7.1, tied: true } },
      { ...one("r3", "anthropic:claude-haiku-5-5", 43), behind: { by: 42.9, tied: false } },
    ],
    ...more,
  };
};

export const chatContent = {
  one: (report = chatReport()): Json<ChatContent> => ({ kind: "report", report }),
  two: (comparison = compared()): Json<ChatContent> => ({ kind: "comparison", comparison }),
  more: (ranking = ranked()): Json<ChatContent> => ({ kind: "ranking", ranking }),
};
export const savedChatReport = (
  more: Partial<Json<SavedReport<ChatContent>>> = {},
): Json<SavedReport<ChatContent>> => ({
  id: "p1",
  name: "",
  createdBy: null,
  createdAt: ago(2.2 * HOUR),
  evaluations: ["r1"],
  content: chatContent.one(),
  gone: [],
  ...more,
});
export const chatPreview = (more: Partial<Json<ChatPreview>> = {}): Json<ChatPreview> => ({
  evaluations: [chatRef()],
  chosen: ["r1"],
  content: chatContent.one(),
  running: false,
  saved: [],
  ...more,
});

/** All is evaluated, with a report. */
export const latestChats = (more: Partial<Json<LatestChats>> = {}): Json<LatestChats> => ({
  state: "reported",
  revision: "abc1234",
  uncommitted: [],
  evaluation: chatRef(),
  covered: { short: { count: 57, of: 57 }, long: { count: 14, of: 14 } },
  report: savedChatReport(),
  before: null,
  commits: null,
  ...more,
});

export const judgeRow = (more: Partial<Json<ChatJudge>> = {}): Json<ChatJudge> => ({
  model: SLOW,
  roles: "roles-1",
  current: true,
  triedAt: ago(HOUR),
  result: judged,
  ...more,
});
export const chatGrading = (more: Partial<Json<ChatGrading>> = {}): Json<ChatGrading> => ({
  inUse: SLOW,
  judges: [judgeRow()],
  people: { met: { count: 9, of: 10 }, missed: { count: 3, of: 4 } },
  open: 1,
  ...more,
});
export const gradeRow = (more: Partial<Json<ChatGradeRow>> = {}): Json<ChatGradeRow> => ({
  ...grade(),
  trial: "t9",
  test: "long-fix",
  title: "Mends the shipping price",
  model: FAST,
  judge: SLOW,
  guide: "It fails when a claim is not so.",
  ruledAt: null,
  ...more,
});
