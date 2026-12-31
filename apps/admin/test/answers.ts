/** What the server answers, in small. A test changes what it is about. */

import type {
  ActiveChat,
  Adoption,
  AppInfo,
  EndedTurn,
  Failures,
  Feedback,
  FindingRow,
  IndexRun,
  IndexState,
  Overview,
  OwnName,
  QueuedReview,
  RepositoryDetail,
  RepositoryRef,
  RepositoryRow,
  ReviewDetail,
  ReviewFailures,
  ReviewQueue,
  ReviewRow,
  ReviewUsage,
  Tally,
  Usage,
  UsagePeriod,
  WatchedScope,
} from "@af/admin-api";
import type { JobPlan, JobView } from "../src/server/job";
import type { Json } from "../src/web/lib/api";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const ago = (milliseconds: number) => new Date(Date.now() - milliseconds).toISOString();
export const listed = <T>(...rows: T[]) => ({ total: rows.length, rows });
/** What still goes on stands apart from the list. */
export const going = <T>(active: T[], ...past: T[]) => ({ active, ...listed(...past) });

export const app: AppInfo = {
  database: { name: "factory", host: "db.example.test" },
  schemas: {
    index: "codebase_index",
    reviews: "auto_review",
    chats: "public",
    evaluator: "chat_evaluator",
  },
  gitlabUrl: "https://git.example.test",
  deployed: false,
  startsRuns: false,
  evaluator: true,
};

export const run = (more: Partial<Json<IndexRun>> = {}): Json<IndexRun> => ({
  id: "run-1",
  startedAt: ago(3.5 * HOUR),
  finishedAt: ago(3.5 * HOUR - 4 * MINUTE),
  seenAt: ago(3.5 * HOUR - 4 * MINUTE),
  outcome: "done",
  listed: 12,
  read: 3,
  failed: 0,
  removed: 0,
  waiting: 0,
  problem: null,
  ...more,
});

export const index = (more: Partial<Json<IndexState>> = {}): Json<IndexState> => ({
  repositories: 12,
  read: 12,
  files: 3400,
  waiting: 0,
  failing: 0,
  asOf: ago(3.5 * HOUR),
  running: null,
  workingOn: [],
  last: run(),
  ...more,
});

export const queue = (more: Partial<Json<ReviewQueue>> = {}): Json<ReviewQueue> => ({
  service: { running: true, lookedAt: ago(30 * SECOND), idle: false },
  rows: [],
  readySince: null,
  stages: { reviewing: 0, ready: 0, lost: 0, settling: 0, retry: 0, held: 0, unwatched: 0 },
  failed: 0,
  day: { reviewed: 4, failed: 0, findings: 7 },
  medianSeconds: 150,
  reviewSeconds: 85,
  ...more,
});

/** All is well. */
export function overview(): Json<Overview> {
  const { rows: _, ...reviews } = queue();
  return {
    index: { data: index(), problem: null },
    reviews: { data: { ...reviews, blocked: [], watched: 2 }, problem: null },
    chats: {
      data: {
        working: 2,
        waiting: 0,
        lost: 0,
        waitingSince: null,
        day: { ended: 40, failed: 1, people: 6 },
        usual: { ended: 500, failed: 10 },
      },
      problem: null,
    },
  };
}

export const missing = { data: null, problem: "missing", said: "no tables" } as const;

const SHA = "0123456789abcdef0123456789abcdef01234567";
export const shop: RepositoryRef = { id: "1", provider: "gitlab", slug: "acme/shop", sha: SHA };
export const common: RepositoryRef = { id: "2", provider: "github", slug: "acme/common", sha: SHA };

export const repository = (
  of: RepositoryRef,
  more: Partial<Json<RepositoryRow>> = {},
): Json<RepositoryRow> => ({
  ...of,
  about: "Sells **things**.",
  languages: ["Java"],
  files: 210,
  state: "current",
  readAt: ago(3.5 * HOUR),
  failure: null,
  ...more,
});

/** A package that `shop` uses, and the line that says so. */
export const used: Json<OwnName> = {
  role: "uses",
  kind: "package",
  key: "com.acme:common",
  name: "com.acme:common",
  detail: "1.2",
  places: [{ path: "app/pom.xml", line: 7 }],
  files: 3,
};

export const detail = (more: Partial<Json<RepositoryDetail>> = {}): Json<RepositoryDetail> => ({
  ...repository(shop),
  description: "Sells things.",
  summary: "",
  readme: "# Shop",
  topics: [],
  owners: ["@acme/shops"],
  owner: null,
  system: null,
  lifecycle: null,
  frameworks: ["Spring Boot"],
  attempts: 0,
  attemptedAt: null,
  names: [
    { role: "uses", kind: "package", count: 30 },
    { role: "provides", kind: "endpoint", count: 4 },
  ],
  ...more,
});

export const job = (more: Partial<Json<JobView>> = {}): Json<JobView> => ({
  state: "idle",
  startedAt: null,
  endedAt: null,
  exitCode: null,
  stopped: false,
  run: null,
  lines: [],
  ...more,
});

export const plan = (more: Partial<Json<JobPlan>> = {}): Json<JobPlan> => ({
  problem: null,
  said: null,
  model: null,
  picked: false,
  atOnce: 4,
  kept: { count: 120, older: 0 },
  dropped: { count: 0, first: [] },
  gitlab: { names: ["acme"], except: ["acme/archive"], url: app.gitlabUrl },
  github: { names: [], except: [] },
  ...more,
});

export const request = (number: number) => ({
  id: `r${number}`,
  provider: "gitlab" as const,
  project: "acme/shop",
  number,
  url: `${app.gitlabUrl}/acme/shop/-/merge_requests/${number}`,
  author: "sam",
});

export const queued = (
  number: number,
  stage: QueuedReview["stage"],
  more: Partial<Json<QueuedReview>> = {},
): Json<QueuedReview> => ({
  ...request(number),
  stage,
  queuedAt: ago(20 * MINUTE),
  dueAt: ago(19 * MINUTE),
  attempts: 0,
  reason: null,
  again: false,
  scope: "acme",
  scopeProblem: null,
  startedAt: null,
  ...more,
});

export const review = (number: number, more: Partial<Json<ReviewRow>> = {}): Json<ReviewRow> => ({
  ...request(number),
  status: "done",
  reason: null,
  closed: false,
  at: ago(1.5 * HOUR),
  seconds: 95,
  model: "acme:large",
  open: { high: 1, medium: 0, low: 2 },
  fixed: 1,
  dismissed: 0,
  good: 2,
  bad: 0,
  ...more,
});

export const finding = (more: Partial<Json<FindingRow>> = {}): Json<FindingRow> => ({
  id: "f1",
  severity: "high",
  outcome: "open",
  objection: null,
  line: 12,
  good: 1,
  bad: 0,
  reactions: { thumbsup: 1 },
  replies: 0,
  because: null,
  model: "acme:large",
  title: "`total` can be null",
  problem: "It throws.",
  fix: "Check it.",
  path: "a/B.java",
  url: `${request(1).url}#note_9`,
  createdAt: ago(1.5 * HOUR),
  review: request(1),
  ...more,
});

/** Findings of merged requests. All that nobody says more about are fixed. */
export const tally = (findings: number, more: Partial<Tally> = {}): Tally => ({
  findings,
  requests: Math.ceil(findings / 2),
  fixed: findings - Object.values(more).reduce((sum, count) => sum + count, 0),
  agreed: 0,
  resolved: 0,
  ignored: 0,
  rejected: 0,
  liked: 0,
  disliked: 0,
  reacted: 0,
  answered: 0,
  ...more,
});
export const feedback = (more: Partial<Json<Feedback>> = {}): Json<Feedback> => ({
  unit: "week",
  periods: [
    { start: "2026-11-30", ...tally(0) },
    { start: "2026-12-07", ...tally(40, { rejected: 8 }) },
    {
      start: "2026-12-14",
      ...tally(60, { rejected: 6, resolved: 2, ignored: 4 }),
      liked: 9,
      disliked: 3,
      reacted: 15,
    },
    { start: "2026-12-21", ...tally(0) },
  ],
  before: { ...tally(80, { rejected: 40 }), liked: 5, disliked: 4 },
  waiting: 3,
  by: "severity",
  segments: listed(
    { key: "high", since: ago(90 * 24 * HOUR), until: ago(HOUR), ...tally(70, { rejected: 7 }) },
    { key: "low", since: ago(80 * 24 * HOUR), until: ago(HOUR), ...tally(8, { rejected: 6 }) },
  ),
  objections: [
    { objection: "wrong", findings: 9 },
    { objection: "thumbs", findings: 5 },
  ],
  rejected: [
    finding({
      outcome: "rejected",
      objection: "wrong",
      because: "`total` is checked before.",
      reactions: { thumbsdown: 2, party_parrot: 1 },
      replies: 1,
    }),
  ],
  reactions: [
    { name: "thumbsup", count: 9 },
    { name: "party_parrot", count: 1 },
  ],
  overviews: { good: 6, bad: 1 },
  models: ["acme:large", "acme:small"],
  reviewers: [
    { version: "v2", since: "2026-12-01T12:00:00.000Z" },
    { version: "v1", since: "2026-09-01T12:00:00.000Z" },
  ],
  ...more,
});

export const reviewDetail = (more: Partial<Json<ReviewDetail>> = {}): Json<ReviewDetail> => ({
  ...review(1),
  scope: "acme",
  stage: null,
  queuedAt: ago(1.5 * HOUR),
  dueAt: ago(1.5 * HOUR),
  attempts: 0,
  startedAt: null,
  headSha: SHA,
  reviewedSha: SHA,
  reviewedAt: ago(1.5 * HOUR),
  overview: null,
  omitted: [],
  partial: false,
  findings: [finding()],
  ...more,
});

export const scope = (more: Partial<Json<WatchedScope>> = {}): Json<WatchedScope> => ({
  id: "s1",
  provider: "gitlab",
  name: "acme",
  startedAt: ago(200 * HOUR),
  problem: null,
  watched: true,
  open: 5,
  failed: 0,
  reviewed: 9,
  findings: 14,
  ...more,
});

export const active = (more: Partial<Json<ActiveChat>> = {}): Json<ActiveChat> => ({
  id: "c1",
  person: "Sam",
  email: "sam@example.test",
  model: null,
  subagent: false,
  doing: "answer",
  state: "working",
  since: ago(90 * SECOND),
  restarts: 0,
  ...more,
});

export const turn = (seq: string, more: Partial<Json<EndedTurn>> = {}): Json<EndedTurn> => ({
  seq,
  chat: "c1",
  personId: "p1",
  person: "Sam",
  email: "sam@example.test",
  model: "anthropic:claude-opus-5-6",
  subagent: false,
  at: ago(1.5 * MINUTE),
  outcome: "answered",
  failure: null,
  milliseconds: 42_000,
  tokens: { input: 120_000, cached: 90_000, output: 800 },
  ...more,
});

/** Two days of a report. */
const [FIRST_DAY, SECOND_DAY] = ["2026-03-01", "2026-03-02"];
const within = (half: number | null, most = half) => ({ half, most });
const quiet = { total: within(null), first: within(null), queue: within(null) };
const speed = {
  total: within(41_000, 300_000),
  first: within(2100, 9000),
  queue: within(200, 1500),
};

export const failures = (more: Partial<Json<Failures>> = {}): Json<Failures> => ({
  unit: "day",
  periods: [
    { start: FIRST_DAY, answered: 0, failed: 0, stopped: 0, ...quiet },
    { start: SECOND_DAY, answered: 96, failed: 4, stopped: 3, ...speed },
  ],
  totals: { answered: 96, failed: 4, stopped: 3, people: 2, ...speed },
  before: { answered: 60, failed: 40, stopped: 0, people: 4, ...speed },
  reasons: [],
  models: [],
  commands: { count: 0, failures: [], wait: within(null) },
  pushes: { published: 0, blocked: 0, uncertain: 0 },
  ...more,
});

const counts = { people: 2, chats: 5, turns: 20, failed: 1, input: 1e6, cached: 8e5, output: 2e4 };
const day = (start: string, more: Partial<UsagePeriod> = {}): UsagePeriod => ({
  ...counts,
  start,
  stopped: 2,
  newPeople: 1,
  ratings: { good: 3, fine: 0, bad: 1 },
  ...more,
});
const totals = { ...counts, newChats: 3, newPeople: 1, ratings: { good: 3, fine: 0, bad: 1 } };
export const usage = (more: Partial<Json<Usage>> = {}): Json<Usage> => ({
  unit: "day",
  periods: [
    day(FIRST_DAY, {
      people: 0,
      newPeople: 0,
      chats: 0,
      turns: 0,
      failed: 0,
      stopped: 0,
      ratings: { good: 0, fine: 0, bad: 0 },
    }),
    day(SECOND_DAY),
  ],
  totals,
  before: { ...totals, people: 4, turns: 16, ratings: { good: 0, fine: 0, bad: 0 } },
  everybody: 9,
  hours: [
    { weekday: 1, hour: 9, turns: 15 },
    { weekday: 3, hour: 14, turns: 5 },
  ],
  people: [
    { ...counts, id: "p1", person: "Sam", email: "sam@example.test", lastAt: ago(1.5 * HOUR) },
    {
      ...counts,
      id: "p2",
      person: "Kim",
      email: "kim@example.test",
      lastAt: ago(1.5 * HOUR),
      turns: 5,
    },
  ],
  models: [{ ...counts, model: null }],
  side: { answers: 0, tokens: 0 },
  reasons: [],
  ...more,
});

export const adoption = (more: Partial<Json<Adoption>> = {}): Json<Adoption> => ({
  steps: [
    { step: "used", chats: 5, people: 2 },
    { step: "command", chats: 4, people: 2 },
    { step: "changed", chats: 2, people: 1 },
    { step: "requested", chats: 1, people: 1 },
  ],
  features: [
    { feature: "index", chats: 3, people: 2 },
    { feature: "jira", chats: 1, people: 1 },
    { feature: "skills", chats: 0, people: 0 },
    { feature: "shares", chats: 0, people: 0 },
  ],
  cohorts: [
    { start: "2026-02-16", people: 4, active: [4, 3, 1] },
    { start: "2026-02-23", people: 0, active: [0, 0] },
    { start: "2026-03-02", people: 1, active: [1] },
  ],
  ...more,
});

const reviews = {
  found: 6,
  clean: 3,
  unchanged: 1,
  failed: 2,
  findings: { high: 2, medium: 5, low: 4 },
  tokens: { input: 900_000, cached: 500_000, output: 9000 },
  time: within(150_000, 600_000),
};
const none = {
  found: 0,
  clean: 0,
  unchanged: 0,
  failed: 0,
  findings: { high: 0, medium: 0, low: 0 },
  tokens: null,
  time: within(null),
};
export const reviewUsage = (more: Partial<Json<ReviewUsage>> = {}): Json<ReviewUsage> => ({
  unit: "day",
  periods: [
    { start: FIRST_DAY, ...none },
    { start: SECOND_DAY, ...reviews },
  ],
  totals: { ...reviews, requests: 7, repositories: 2, people: 3 },
  before: { ...none, requests: 0, repositories: 0, people: 0 },
  covered: [
    { what: "reviewed", requests: 8 },
    { what: "failed", requests: 1 },
    { what: "draft", requests: 1 },
  ],
  repositories: listed({
    provider: "gitlab",
    project: "acme/shop/api",
    requests: 7,
    reviews: 10,
    failed: 2,
    findings: 11,
  }),
  models: [
    {
      model: "acme:large",
      reviews: 10,
      failed: 2,
      findings: 11,
      tokens: reviews.tokens,
      time: reviews.time,
    },
  ],
  ...more,
});

export const reviewFailures = (more: Partial<Json<ReviewFailures>> = {}): Json<ReviewFailures> => ({
  unit: "day",
  periods: [
    { start: FIRST_DAY, done: 5, recovered: 0, failed: 0, superseded: 0 },
    { start: SECOND_DAY, done: 3, recovered: 2, failed: 10, superseded: 1 },
  ],
  totals: { done: 8, recovered: 2, failed: 10, superseded: 1 },
  before: { done: 98, recovered: 0, failed: 2, superseded: 0 },
  reasons: [
    {
      reason: "model",
      count: 14,
      periods: [2, 12],
      gaveUp: 10,
      repositories: 1,
      lastAt: ago(2.5 * HOUR),
    },
    {
      reason: "unreachable",
      count: 1,
      periods: [1, 0],
      gaveUp: 0,
      repositories: 1,
      lastAt: ago(30 * HOUR),
    },
  ],
  repositories: listed({ provider: "gitlab", project: "acme/shop/api", failed: 10, reviews: 10 }),
  tokens: { all: 1_000_000, lost: 250_000 },
  latest: [
    { ...request(1), reason: "model", at: ago(2.5 * HOUR), since: true },
    { ...request(2), reason: "model", at: ago(3.5 * HOUR), since: false },
  ],
  ...more,
});
