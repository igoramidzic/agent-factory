import type { EventDto, TaskDto } from "@af/core/api-contract";
import type { StepId } from "./task-tour";

/** The tour's pretend task: real events on a script, so the real components can show it. */
export const PRACTICE_REPO = "practice/storefront";
export const PRACTICE_PROMPT =
  "Clear the search field when someone presses Escape, and add a test for it.";

const check = (command: string, durationMs: number, output = "") => ({
  command,
  passed: true,
  durationMs,
  output,
});
const ran = (role: string, tool: string, durationMs: number, outputTail = "") => ({
  role,
  tool,
  phase: "finished",
  exitCode: 0,
  durationMs,
  outputTail,
});

/** Seconds into the task, the event, and what it says. */
const SCRIPT: readonly [at: number, type: EventDto["type"], payload: EventDto["payload"]][] = [
  [0, "task.created", {}],
  [0, "repo.resolved", { slug: PRACTICE_REPO }],
  [0, "step.started", { step: "container" }],
  [6, "task.status", { status: "running" }],
  [7, "step.started", { step: "workspace" }],
  [10, "task.log", { message: "Sandbox ready, repository cloned (3s)." }],
  [11, "step.started", { step: "setup" }],
  [12, "task.log", { message: "Running setup: `pnpm install`" }],
  [17, "task.log", { message: "Setup took 5s." }],

  [18, "step.started", { step: "implement" }],
  [24, "agent.tool", { role: "author", tool: "bash", summary: "rg -l SearchField src" }],
  [27, "agent.tool", ran("author", "bash", 1000, "src/components/search-field.tsx")],
  [
    38,
    "agent.message",
    {
      role: "author",
      text: "Every page shares one search field, so I only need to handle Escape there.",
    },
  ],
  [
    52,
    "agent.tool",
    { role: "author", tool: "edit", summary: "src/components/search-field.tsx +5 −1" },
  ],
  [58, "agent.tool", ran("author", "edit", 1000)],
  [
    68,
    "agent.tool",
    { role: "author", tool: "edit", summary: "test/search-field.test.tsx +14 −0" },
  ],
  [74, "agent.tool", ran("author", "edit", 1000)],
  [
    88,
    "agent.message",
    { role: "author", text: "Escape now clears the field. Running the checks." },
  ],
  [94, "step.started", { step: "verify" }],
  [104, "verify.result", check("pnpm lint", 2400)],
  [116, "verify.result", check("pnpm test", 6100, "✓ Escape clears the search field")],

  [118, "step.started", { step: "review", round: 1, maxRounds: 3 }],
  [123, "agent.tool", { role: "reviewer", tool: "bash", summary: "git diff main" }],
  [125, "agent.tool", ran("reviewer", "bash", 1000)],
  [
    134,
    "agent.message",
    { role: "reviewer", text: "The change is small and focused. Checking the test covers it." },
  ],
  [
    146,
    "review.round",
    {
      round: 1,
      maxRounds: 3,
      verdict: "approve",
      summary: "The change works and the test covers it.",
      findings: [],
    },
  ],
  [148, "step.started", { step: "publish" }],

  [152, "pr.opened", { number: 42 }],
  [
    152,
    "task.completed",
    { summary: "Pressing Escape clears the search field and keeps the cursor in it." },
  ],
];
const STARTED = 6;
const END = 152;

/** The part of the script each step plays, and how many seconds it takes on screen. */
const SCENES: Partial<Record<StepId, { from: number; to: number; plays: number }>> = {
  // Just under way, setup already has the widest bar, so it has no need to grow into it.
  asked: { from: 0.1, to: 0.1, plays: 0 },
  stages: { from: 0.1, to: 0.1, plays: 0 },
  container: { from: 0.1, to: 17, plays: 7 },
  code: { from: 18, to: 117, plays: 12 },
  steer: { from: 117, to: 117, plays: 0 },
  review: { from: 118, to: 147, plays: 8 },
  publish: { from: 148, to: 151, plays: 3 },
};

/** How far into the task a step is, `elapsed` ms after it came up. */
export function practiceClock(step: StepId, elapsed: number): number {
  const scene = SCENES[step];
  if (!scene) return END;
  const { from, to, plays } = scene;
  const played = Math.max(0, elapsed);
  return played >= plays * 1000 ? to : from + ((to - from) * played) / (plays * 1000);
}

/** The task as it stands `seconds` in, had it been sent at `sentAt`. */
export function practiceTask(
  sentAt: number,
  seconds = END,
): { task: TaskDto; events: EventDto[]; now: number } {
  const iso = (at: number) => new Date(sentAt + at * 1000).toISOString();
  const done = seconds >= END;
  const task: TaskDto = {
    id: "practice",
    title: "Clear the search field with Escape",
    prompt: PRACTICE_PROMPT,
    requester: null,
    mine: true,
    status: done ? "completed" : seconds < STARTED ? "queued" : "running",
    phase: done ? "done" : "implement",
    tla: null,
    repo: null,
    repoSlug: PRACTICE_REPO,
    repoUrl: null,
    result: done
      ? {
          kind: "pull_request",
          url: "https://gitlab.example/practice/storefront/-/merge_requests/42",
          number: 42,
          branch: "agents/clear-search-with-escape",
          draft: false,
          reviewerRequested: null,
        }
      : null,
    error: null,
    reviewRounds: done ? 1 : 0,
    turns: 1,
    createdAt: iso(0),
    updatedAt: iso(seconds),
    startedAt: seconds < STARTED ? null : iso(STARTED),
    finishedAt: done ? iso(END) : null,
  };
  const events = SCRIPT.filter(([at]) => at <= seconds).map(([at, type, payload], index) => ({
    seq: index + 1,
    taskId: task.id,
    type,
    payload,
    createdAt: iso(at),
  }));
  return { task, events, now: sentAt + seconds * 1000 };
}

const HOUR = 3600;
const EARLIER = [
  ["Show prices with tax", "completed", 41, 2 * HOUR],
  ["Fix the checkout total on refunds", "completed", 38, 5 * HOUR],
  ["Add a size guide to product pages", "completed", 35, 26 * HOUR],
] as const;

/** A task list for the tour: the practice task, one still going and a few from before. */
export function practiceTasks(sentAt: number): TaskDto[] {
  const { task } = practiceTask(sentAt);
  const at = (secondsAgo: number) => new Date(sentAt - secondsAgo * 1000).toISOString();
  return [
    task,
    {
      ...task,
      id: "practice-running",
      title: "Speed up product search",
      status: "running",
      phase: "implement",
      result: null,
      reviewRounds: 0,
      createdAt: at(100),
      startedAt: at(90),
      updatedAt: at(0),
      finishedAt: null,
      activity: [
        {
          seq: 1,
          taskId: "practice-running",
          type: "step.started",
          payload: { step: "implement" },
          createdAt: at(70),
        },
      ],
    },
    ...EARLIER.map(([title, status, number, ago]): TaskDto => {
      const result = task.result?.kind === "pull_request" ? { ...task.result, number } : null;
      return {
        ...task,
        id: `practice-${number}`,
        title,
        status,
        result,
        createdAt: at(ago + 200),
        startedAt: at(ago + 190),
        updatedAt: at(ago),
        finishedAt: at(ago),
      };
    }),
  ];
}
