/** What the server answers, in small. A test changes what it is about. */

import type {
  ActiveChat,
  AppInfo,
  EndedTurn,
  Failures,
  Feedback,
  FindingRow,
  IndexRun,
  IndexState,
  LinkedRow,
  Overview,
  QueuedReview,
  RepositoryDetail,
  RepositoryRef,
  RepositoryRow,
  ReviewDetail,
  ReviewQueue,
  ReviewRow,
  Tally,
  Usage,
  UsageDay,
  WatchedScope,
} from "@af/admin-api";
import type { JobPlan, JobView } from "../src/server/job";
import type { Json } from "../src/web/lib/api";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const ago = (milliseconds: number) => new Date(Date.now() - milliseconds).toISOString();
export const listed = <T>(...rows: T[]) => ({ total: rows.length, rows });

export const app: AppInfo = {
  database: { name: "factory", host: "db.example.test" },
  schemas: { index: "codebase_index", reviews: "auto_review", chats: "public" },
  gitlabUrl: "https://git.example.test",
  deployed: false,
  startsRuns: false,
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
  uses: 1,
  usedBy: 0,
  ...more,
});

/** The line of `shop` that says that it uses what `common` publishes. */
export const link: Json<LinkedRow["names"][number]> = {
  used: {
    kind: "package",
    key: "com.acme:common",
    name: "com.acme:common",
    detail: "1.2",
    places: [{ path: "app/pom.xml", line: 7 }],
    files: 3,
  },
  provided: {
    kind: "package",
    key: "com.acme:common",
    name: "com.acme:common",
    detail: "",
    places: [{ path: "pom.xml", line: 2 }],
    files: 1,
  },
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
  nearest: { uses: [{ repository: common, names: 1, first: link.provided }], usedBy: [] },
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

export const failures = (more: Partial<Json<Failures>> = {}): Json<Failures> => ({
  answered: 96,
  failed: 4,
  stopped: 3,
  reasons: [],
  speed: {
    total: { half: 41_000, most: 300_000 },
    first: { half: 2100, most: 9000 },
    queue: { half: 200, most: 1500 },
  },
  commands: { count: 0, failures: [], wait: { half: null, most: null } },
  pushes: { published: 0, blocked: 0, uncertain: 0 },
  ...more,
});

const counts = { people: 2, chats: 5, turns: 20, failed: 1, input: 1e6, cached: 8e5, output: 2e4 };
const day = (day: string, more: Partial<UsageDay> = {}): UsageDay => ({
  ...counts,
  day,
  stopped: 2,
  ...more,
});
export const usage = (more: Partial<Json<Usage>> = {}): Json<Usage> => ({
  days: [day("2026-03-01", { turns: 0, failed: 0, stopped: 0 }), day("2026-03-02")],
  totals: { ...counts, newChats: 3, everybody: 9 },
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
  ratings: { good: 3, fine: 0, bad: 1 },
  ...more,
});
