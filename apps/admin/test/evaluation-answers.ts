/** What the server answers about evaluations, in small. A test changes what it is about. */

import type {
  Check,
  Compared,
  Contender,
  Evaluation,
  EvaluationCase,
  EvaluationDetail,
  EvaluationList,
  EvaluationRef,
  EvaluationRow,
  GradedFinding,
  Grading,
  GroupResult,
  InstructionsDetail,
  InstructionsVersion,
  JudgeResult,
  KnownVersion,
  LatestReviews,
  Misjudged,
  ModelResult,
  PastScore,
  RankedReviews,
  Report,
  Reported,
  ReportRef,
  ReviewPreview,
  ReviewReport,
  Runner,
  Setup,
  SavedReport,
  SizeResult,
  Standing,
  TestCase,
  TestCaseDetail,
  TimeResult,
  TrialCell,
  TrialDetail,
  TrialFinding,
} from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import { ago, HOUR, SECOND } from "./answers";

export const HAIKU: Contender = { model: "anthropic:claude-haiku-5-5", effort: "low" };
export const SONNET: Contender = { model: "anthropic:claude-sonnet-5-6", effort: "low" };
export const OPUS: Contender = { model: "anthropic:claude-opus-5-6", effort: "low" };

export const share = (count: number, of: number) => ({ count, of });
const none = share(0, 0);

export const group = (
  name: GroupResult["group"],
  more: Partial<Json<GroupResult>> = {},
): Json<GroupResult> => ({
  group: name,
  reviews: 10,
  cases: 10,
  score: { value: 80, low: 70, high: 90 },
  bugs: share(12, 15),
  falseAlarms: 0.2,
  unfinished: 0,
  tokens: { input: 30_000, cached: 20_000, output: 2000 },
  ...more,
});

export const time = (
  from: number,
  to: number | null,
  more: Partial<TimeResult> = {},
): TimeResult => ({ from, to, reviews: 10, median: 24, most: 40, longest: 65, ...more });

export const result = (
  contender: Contender,
  more: Partial<Json<ModelResult>> = {},
): Json<ModelResult> => ({
  ...contender,
  trials: { waiting: 0, running: 0, done: 10, failed: 0 },
  reviews: 10,
  cases: 10,
  score: { value: 80, low: 70, high: 90 },
  behind: null,
  partly: false,
  bugs: share(12, 15),
  severity: { high: share(6, 6), medium: share(4, 6), low: share(2, 3) },
  kind: {
    logic: share(8, 9),
    callers: share(4, 6),
    data: none,
    concurrency: none,
    errors: none,
    security: none,
    rules: none,
    goal: share(1, 2),
  },
  reach: { change: share(9, 9), file: none, repository: share(3, 6) },
  falseAlarms: 0.2,
  real: 0,
  unclear: 0,
  clean: share(2, 2),
  steady: null,
  unfinished: 0,
  tokens: { input: 30_000, cached: 20_000, output: 2000 },
  seconds: 24,
  times: [time(0, 99)],
  groups: [group("standard")],
  sizes: [],
  handles: null,
  replaced: [],
  ...more,
});

export const size = (
  step: number,
  lines: number,
  found: number,
  more: Partial<Json<SizeResult>> = {},
): Json<SizeResult> => ({
  step,
  lines,
  reviews: 2,
  bugs: share(found, 16),
  falseAlarms: 0.5,
  shown: 1,
  tokens: { input: 40_000, cached: 0, output: 1000 },
  seconds: 30,
  ...more,
});

export const pullRequest = (
  id: string,
  more: Partial<Json<EvaluationCase>> = {},
): Json<EvaluationCase> => ({
  id,
  title: `Change ${id}`,
  codebase: "Shop",
  lines: 40,
  bugs: 2,
  size: null,
  seconds: 24,
  changed: false,
  ...more,
});

export const cell = (caseId: string, more: Partial<Json<TrialCell>> = {}): Json<TrialCell> => ({
  id: `trial-${caseId}`,
  caseId,
  repeat: 1,
  status: "done",
  reason: null,
  planted: 2,
  found: 1,
  verdicts: { found: 1, real: 0, false: 0, unclear: 0 },
  seconds: 24,
  agreed: null,
  ...more,
});

const evaluation: Json<Evaluation> = {
  id: "e1",
  name: "A first look",
  kind: "reviews",
  ...SONNET,
  instructions: { reviewer: ["r2"], judge: ["j1"] },
  judge: OPUS.model,
  startedBy: "Ada",
  createdAt: ago(3.5 * HOUR),
  state: "finished",
  stopped: null,
  trials: { waiting: 0, running: 0, done: 20, failed: 0 },
  lastAt: ago(2.5 * HOUR),
  used: 700_000,
  tokenLimit: null,
};

export const evaluationRow = (more: Partial<Json<EvaluationRow>> = {}): Json<EvaluationRow> => ({
  ...evaluation,
  score: 75.4,
  handles: null,
  cases: 10,
  repeats: 1,
  ...more,
});

/** What still goes on, and those that are over. */
export const evaluationList = (
  active: Json<EvaluationRow>[],
  ...rows: Json<EvaluationRow>[]
): Json<EvaluationList> => {
  const judges = rows.filter(({ kind }) => kind === "judges").length;
  return { active, kind: "all", rows, totals: { reviews: rows.length - judges, judges } };
};

/** Two pull requests, and one of them has no bug. */
export const evaluationDetail = (
  more: Partial<Json<EvaluationDetail>> = {},
): Json<EvaluationDetail> => ({
  ...evaluation,
  result: result(SONNET),
  cases: [pullRequest("shop/a"), pullRequest("shop/b", { bugs: 0 })],
  cells: [
    cell("shop/a", { verdicts: { found: 1, real: 0, false: 1, unclear: 0 } }),
    cell("shop/b", { planted: 0, found: 0 }),
  ],
  sought: [
    { ...BUGS[0], caseId: "shop/a", tries: [{ trial: "trial-shop/a", repeat: 1, found: true }] },
    { ...BUGS[1], caseId: "shop/a", tries: [{ trial: "trial-shop/a", repeat: 1, found: false }] },
  ],
  judged: null,
  misjudged: [],
  modelTokens: { input: 500_000, cached: 400_000, output: 100_000 },
  judgeTokens: { input: 90_000, cached: 0, output: 10_000 },
  ...more,
});

export const judgeResult = (
  model: string,
  more: Partial<Json<JudgeResult>> = {},
): Json<JudgeResult> => ({
  model,
  waiting: 0,
  running: 0,
  done: 10,
  failed: 0,
  unfinished: 0,
  right: share(23, 23),
  wrong: share(31, 32),
  unclear: 1,
  tokens: { input: 300_000, cached: 0, output: 30_000 },
  seconds: 90,
  ...more,
});

export const misjudged = (more: Partial<Json<Misjudged>> = {}): Json<Misjudged> => ({
  id: "m1",
  trial: "t9",
  model: HAIKU.model,
  caseId: "shop/a",
  title: "`total` is wrong",
  problem: "It adds the tax twice.",
  path: "src/total.ts",
  line: 8,
  bug: null,
  bugTitle: null,
  because: "The tax is only added once.",
  verdict: "real",
  bugs: [],
  said: "It may be.",
  ...more,
});

const BUGS = [
  { id: "twice", severity: "high", kind: "logic", reach: "change", title: "The tax counts twice" },
  { id: "late", severity: "low", kind: "callers", reach: "repository", title: "It comes late" },
] as const;

export const trialFinding = (more: Partial<Json<TrialFinding>> = {}): Json<TrialFinding> => ({
  id: "f1",
  severity: "high",
  title: "`total` adds the tax twice",
  problem: "10 is 12.",
  fix: "Add it once.",
  path: "src/total.ts",
  line: 8,
  verdict: "found",
  bugs: ["twice"],
  judged: { verdict: "found", bugs: ["twice"], because: "It names the same line." },
  ruling: null,
  known: null,
  ...more,
});

export const trialDetail = (more: Partial<Json<TrialDetail>> = {}): Json<TrialDetail> => ({
  id: "t1",
  evaluation: "e1",
  evaluationName: "A first look",
  kind: "reviews",
  ...SONNET,
  caseId: "shop/a",
  title: "Add the tax",
  changed: false,
  repeat: 2,
  status: "done",
  reason: null,
  judgeModel: OPUS.model,
  finishedAt: ago(2.5 * HOUR),
  seconds: 24,
  tokens: { input: 30_000, cached: 20_000, output: 2000 },
  judgeTokens: { input: 9000, cached: 0, output: 1000 },
  served: ["claude-sonnet-5-6"],
  shown: 1,
  found: ["twice"],
  verdicts: { found: 1, real: 0, false: 1, unclear: 0 },
  planted: BUGS.map((bug) => ({ ...bug, problem: `Of ${bug.id}.`, promise: null, places: [] })),
  overview: "It adds the **tax**.",
  refuted: 1,
  omitted: [],
  read: ["src/tax.ts"],
  findings: [
    trialFinding(),
    trialFinding({
      id: "f2",
      severity: "low",
      title: "The name is wrong",
      verdict: "false",
      bugs: [],
      judged: { verdict: "false", bugs: [], because: "It is the name that all use." },
    }),
  ],
  attempts: 1,
  dueAt: ago(3 * HOUR),
  tested: null,
  reviewer: "r1",
  judge: "j1",
  ...more,
});

export const testCase = (id: string, more: Partial<Json<TestCase>> = {}): Json<TestCase> => ({
  id,
  title: `Change ${id}`,
  lines: { added: 30, removed: 10 },
  files: 3,
  size: null,
  group: "standard",
  codebase: { id: "shop", name: "Shop", language: "TypeScript", about: "Sells things" },
  bugs: BUGS.map((bug, index) => ({ ...bug, found: share(4 - 4 * index, 4) })),
  reviews: 4,
  falseAlarms: 2,
  ...more,
});

export const testCaseDetail = (more: Partial<Json<TestCaseDetail>> = {}): Json<TestCaseDetail> => ({
  ...testCase("shop/a", { title: "Add the tax" }),
  request: { title: "Add the tax", description: "", author: "noor", branch: "tax" },
  changed: [
    {
      path: "src/total.ts",
      status: "modified",
      added: 1,
      removed: 1,
      lines: [
        { old: null, new: null, text: "@@ -1,2 +1,2 @@" },
        { old: 1, new: 1, text: " const tax = 2;" },
        { old: 2, new: null, text: "-return sum;" },
        { old: null, new: 2, text: "+return sum + tax + tax;" },
      ],
    },
    { path: "src/big.ts", status: "added", added: 900, removed: 0, lines: null },
  ],
  planted: BUGS.map((bug, index) => ({
    ...bug,
    problem: `Of ${bug.id}.`,
    places: index ? [] : [{ path: "src/total.ts", line: 2, side: "new" as const }],
  })),
  known: [
    { verdict: "wrong", claim: "The sum can be null", because: "It starts at 0.", places: [] },
    { verdict: "real", claim: "There is no test", because: "There is none.", places: [] },
  ],
  models: [{ ...OPUS, reviews: 4, found: [share(4, 4), share(0, 4)], falseAlarms: 2 }],
  others: [
    {
      id: "o1",
      trial: "t3",
      model: OPUS.model,
      title: "It rounds down",
      path: "a.ts",
      line: 3,
      verdict: "real",
      because: "It does.",
    },
  ],
  ...more,
});

export const past = (
  contender: Contender,
  days: number,
  score: number,
  more: Partial<Json<PastScore>> = {},
): Json<PastScore> => ({
  ...contender,
  evaluation: `e${days}`,
  name: `Run ${days}`,
  at: ago(days * 24 * HOUR),
  score: { value: score, low: score - 10, high: score + 5 },
  cases: 10,
  judge: OPUS.model,
  tokens: { input: 30_000, cached: 0, output: 1000 },
  differs: [],
  ...more,
});

export const standing = (more: Partial<Json<Standing>> = {}): Json<Standing> => ({
  inUse: SONNET,
  judge: OPUS.model,
  cases: 10,
  older: 0,
  results: [
    result(OPUS, { score: { value: 88, low: 80, high: 95 } }),
    result(SONNET, { behind: { by: 13, tied: false } }),
  ],
  past: [past(SONNET, 9, 60), past(SONNET, 2, 75), past(OPUS, 2, 88)],
  ...more,
});

export const graded = (more: Partial<Json<GradedFinding>> = {}): Json<GradedFinding> => ({
  id: "g1",
  trial: "t3",
  model: SONNET.model,
  caseId: "shop/a",
  title: "It rounds down",
  problem: "1.99 is 1.",
  path: "a.ts",
  line: 3,
  planted: BUGS.map(({ id, title }) => ({ id, title })),
  verdict: "unclear",
  bugs: [],
  because: "It depends.",
  ruling: null,
  ruledBugs: [],
  ruledBecause: null,
  ruledBy: null,
  ruledAt: null,
  ...more,
});

export const grading = (more: Partial<Json<Grading>> = {}): Json<Grading> => ({
  inUse: OPUS.model,
  labelled: share(23, 55),
  judges: [judgeResult(OPUS.model)],
  people: share(3, 4),
  open: 1,
  ...more,
});

/** So many tokens, a tenth of them for the judge. */
export const took = (all: number) => ({
  tokens: { input: 0.8 * all, cached: 0, output: 0.1 * all },
  judgeTokens: { input: 0.1 * all, cached: 0, output: 0 },
});

export const setup = (more: Partial<Json<Setup>> = {}): Json<Setup> => ({
  models: [HAIKU.model, SONNET.model, OPUS.model],
  efforts: ["low", "medium", "high"],
  most: 100,
  inUse: SONNET,
  instructions: { version: "r2", evaluations: 1 },
  judge: OPUS.model,
  cases: [
    ...[
      { id: "shop/a", codebase: "Shop", title: "Add the tax", lines: 40, bugs: 2, labelled: 4 },
      { id: "shop/b", codebase: "Shop", title: "Drop the tax", lines: 20, bugs: 0, labelled: 0 },
      { id: "bank/a", codebase: "Bank", title: "Pay", lines: 60, bugs: 1, labelled: 2 },
    ].map((test) => ({ ...test, size: null, group: "standard" as const })),
    ...[0, 1].map((step) => ({
      id: `change-size/shop-${step}`,
      codebase: "Change size",
      title: `Release ${step}`,
      lines: 100 + 1000 * step,
      bugs: 8,
      size: step,
      group: "standard" as const,
      labelled: 0,
    })),
  ],
  usual: [
    { ...SONNET, caseId: "shop/a", ...took(40_000), seconds: 30 },
    { ...SONNET, caseId: "shop/b", ...took(20_000), seconds: 20 },
  ],
  ...more,
});

export const runner = (more: Partial<Json<Runner>> = {}): Json<Runner> => ({
  state: "ready",
  works: true,
  atOnce: 2,
  seenAt: ago(5 * SECOND),
  said: [],
  ...more,
});

export const evaluationRef = (more: Partial<Json<EvaluationRef>> = {}): Json<EvaluationRef> => ({
  id: "e1",
  name: "A first look",
  kind: "reviews",
  ...SONNET,
  judge: OPUS.model,
  instructions: { reviewer: ["r2"], judge: ["j1"] },
  createdAt: ago(3.5 * HOUR),
  finished: true,
  ...more,
});

/** Two of them are of the same day. */
export const versions: Json<KnownVersion>[] = [
  { version: "r0", for: "reviewer", since: "2026-12-18T12:00:00.000Z" },
  { version: "j1", for: "judge", since: "2026-12-20T12:00:00.000Z" },
  { version: "r1", for: "reviewer", since: "2026-12-20T12:00:00.000Z" },
  { version: "r2", for: "reviewer", since: "2026-12-28T11:00:00.000Z" },
  { version: "r3", for: "reviewer", since: "2026-12-28T13:00:00.000Z" },
];

export const instructionsVersion = (
  more: Partial<Json<InstructionsVersion>> = {},
): Json<InstructionsVersion> => ({
  version: "r2",
  for: "reviewer",
  since: ago(4.5 * HOUR),
  inUse: true,
  lost: false,
  evaluations: [],
  changes: [
    {
      kind: "prompt",
      name: "Finding problems",
      change: "changed",
      lines: { added: 1, removed: 1 },
    },
    { kind: "tool", name: "search", change: "added", lines: { added: 9, removed: 0 } },
  ],
  ...more,
});

/** The second version of three, compared with the first. */
export const instructionsDetail = (
  more: Partial<Json<InstructionsDetail>> = {},
): Json<InstructionsDetail> => ({
  ...instructionsVersion(),
  parts: [
    { kind: "prompt", name: "Finding problems", text: "Read all of it.\nLook for defects." },
    { kind: "tool", name: "search", text: "Finds a text." },
    { kind: "limit", name: "Limits", text: "Steps of each run: 48" },
  ],
  against: {
    version: "r1",
    since: ago(30 * HOUR),
    changes: [
      {
        kind: "prompt",
        name: "Finding problems",
        change: "changed",
        lines: { added: 1, removed: 1 },
        diff: [
          { old: null, new: null, text: "@@ -1,2 +1,2 @@", marks: [] },
          { old: 1, new: 1, text: " Read all of it.", marks: [] },
          { old: 2, new: null, text: "-Look for problems.", marks: [[10, 18]] },
          { old: null, new: 2, text: "+Look for defects.", marks: [[10, 17]] },
        ],
      },
      {
        kind: "tool",
        name: "search",
        change: "added",
        lines: { added: 1, removed: 0 },
        diff: [{ old: null, new: 1, text: "+Finds a text.", marks: [] }],
      },
    ],
  },
  others: [
    { version: "r3", since: ago(HOUR), inUse: false },
    { version: "r1", since: ago(30 * HOUR), inUse: false },
  ],
  ...more,
});

const { startedBy: _, trials: __, stopped: ___, ...told } = evaluation;
export const reported = (more: Partial<Json<Reported>> = {}): Json<Reported> => ({
  ...told,
  createdAt: "2026-12-28T10:00:00.000Z",
  lastAt: "2026-12-28T11:00:00.000Z",
  cases: 10,
  repeats: 3,
  ...more,
});

const TWICE = { ...BUGS[0], title: "The tax counts twice." };
const LATE = { ...BUGS[1], title: "It comes late." };
const ADDED = { caseId: "shop/a", tries: 3, title: "Add the tax", group: "standard" } as const;

/** Of the model in use, with one bug that it missed. */
export const report = (more: Partial<Json<Report>> = {}): Json<Report> => ({
  evaluation: reported(),
  result: result(SONNET, { bugs: share(41, 45), reviews: 30 }),
  inUse: { ...SONNET, instructions: "r2" },
  missed: [{ ...ADDED, bug: TWICE, foundElsewhere: true }],
  shortfalls: [],
  obstacles: [],
  judge: {
    model: OPUS.model,
    itself: false,
    tested: judgeResult(OPUS.model),
    sample: { size: 20, of: 10, count: 9 },
  },
  people: null,
  covered: [
    { group: "standard", cases: 10, of: 59, bugs: 15, clean: 2 },
    { group: "infrastructure", cases: 0, of: 12, bugs: 0, clean: 0 },
  ],
  larger: { cases: 0, of: 12, bugs: 0, clean: 0 },
  languages: ["Go", "TypeScript"],
  ...more,
});

/** Two models with the same instructions. The better one takes more tokens. */
export const compared = (more: Partial<Json<Compared>> = {}): Json<Compared> => ({
  about: "model",
  unknown: null,
  base: reported({ id: "e0", name: "", createdAt: "2026-12-28T09:00:00.000Z" }),
  next: reported({ ...OPUS, id: "e1", name: "" }),
  cases: { shared: 10, base: 12, next: 10 },
  checks: [
    check("bugs", 80, 91.1, { chance: 4.2 }),
    check("falseAlarms", 2.4, 2, { chance: 0.6, tied: true }),
    check("failed", 0, 0, { tied: true }),
    check("tokens", 32_000, 64_000, { chance: 1500.4 }),
  ],
  lead: { by: 8.2, tied: false },
  release: null,
  results: {
    base: result(SONNET),
    next: result(OPUS, { score: { value: 88, low: 80, high: 95 }, bugs: share(41, 45) }),
  },
  found: { both: 11, neither: 1 },
  only: { base: [{ ...ADDED, bug: LATE }], next: [{ ...ADDED, bug: TWICE }] },
  targets: { bugs: 0, falseAlarms: 0, failed: 2, tokens: 10, usual: true },
  changes: { reviewer: [], judge: [] },
  ...more,
});

/** One number of both. It has no target, unless a test says more. */
export const check = (
  measure: Check["measure"],
  base: number,
  next: number,
  more: Partial<Check> = {},
): Check => ({
  measure,
  base,
  next,
  chance: null,
  tied: false,
  target: null,
  state: null,
  ...more,
});

/** The same model with new instructions, which reach every target. */
export const released = (more: Partial<Json<Compared>> = {}): Json<Compared> =>
  compared({
    about: "instructions",
    base: reported({
      id: "e0",
      name: "",
      createdAt: "2026-12-20T10:00:00.000Z",
      instructions: { reviewer: ["r1"], judge: ["j1"] },
    }),
    next: reported(),
    checks: [
      check("bugs", 88.9, 91.1, { chance: 4.2, tied: true, target: 88.9, state: "met" }),
      check("falseAlarms", 2.4, 2, { chance: 0.6, tied: true, target: 2.4, state: "met" }),
      check("failed", 0, 0, { tied: true, target: 2, state: "met" }),
      check("tokens", 31_000, 32_000, {
        chance: 1500.4,
        tied: true,
        target: 34_100,
        state: "met",
      }),
    ],
    lead: { by: 1.2, tied: true },
    release: { verdict: "ready", lost: [] },
    results: {
      base: result(SONNET, { bugs: share(40, 45), reviews: 30 }),
      next: result(SONNET, { bugs: share(41, 45), reviews: 30 }),
    },
    changes: {
      reviewer: [
        {
          kind: "prompt",
          name: "Finding problems",
          change: "changed",
          lines: { added: 2, removed: 1 },
        },
        { kind: "limit", name: "Limits", change: "changed", lines: { added: 1, removed: 1 } },
      ],
      judge: [],
    },
    ...more,
  });

/** Three models with the same instructions. The first is ahead of the last, and not of the second. */
export const ranked = (more: Partial<Json<RankedReviews>> = {}): Json<RankedReviews> => ({
  differs: ["model"],
  unknown: null,
  cases: 10,
  found: { all: 11, none: 1 },
  some: [
    { ...ADDED, bug: TWICE, found: [true, true, false] },
    { ...ADDED, bug: LATE, found: [false, true, false] },
  ],
  ranked: [
    {
      evaluation: reported({ ...OPUS, id: "e1", name: "" }),
      result: result(OPUS, { score: { value: 88, low: 80, high: 95 } }),
      behind: null,
    },
    {
      evaluation: reported({ id: "e0", name: "" }),
      result: result(SONNET, { score: { value: 85, low: 75, high: 92 } }),
      behind: { by: 3.1, tied: true },
    },
    {
      evaluation: reported({ ...HAIKU, id: "e2", name: "" }),
      result: result(HAIKU, { score: { value: 60, low: 50, high: 70 } }),
      behind: { by: 28.2, tied: false },
    },
  ],
  ...more,
});

export const reviewContent = {
  one: (one = report()): Json<ReviewReport> => ({ kind: "report", report: one, versions }),
  two: (two = compared()): Json<ReviewReport> => ({
    kind: "comparison",
    comparison: two,
    versions,
  }),
  more: (all = ranked()): Json<ReviewReport> => ({ kind: "ranking", ranking: all, versions }),
};

export const reportRef = (more: Partial<Json<ReportRef>> = {}): Json<ReportRef> => ({
  id: "p1",
  name: "",
  createdBy: null,
  createdAt: ago(2.2 * HOUR),
  evaluations: ["e1"],
  ...more,
});
export const savedReport = (
  more: Partial<Json<SavedReport<ReviewReport>>> = {},
): Json<SavedReport<ReviewReport>> => ({
  ...reportRef(),
  content: reviewContent.one(),
  gone: [],
  ...more,
});
export const preview = (more: Partial<Json<ReviewPreview>> = {}): Json<ReviewPreview> => ({
  evaluations: [{ ...evaluationRef(), shared: 10 }],
  chosen: ["e1"],
  content: reviewContent.one(),
  running: false,
  saved: [],
  ...more,
});

/** All is evaluated, with a report. */
export const latestReviews = (more: Partial<Json<LatestReviews>> = {}): Json<LatestReviews> => ({
  state: "reported",
  inUse: { ...SONNET, instructions: "r2" },
  evaluation: evaluationRef(),
  sameModel: true,
  covered: share(59, 59),
  report: reportRef(),
  before: null,
  changes: null,
  ...more,
});
