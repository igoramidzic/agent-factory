/** The practice task has the real task page's layout, at an address no real task can have. */
export const PRACTICE_PATH = "/tasks/practice";

/**
 * The tour opens on an empty page. When, in milliseconds, the composer starts to arrive,
 * and when the guide lights it up.
 */
export const OPENING = { enter: 600, light: 1600 };

/**
 * Sending the request shows the composer busy for a moment, fades its controls out, then turns it
 * into the message on the task page. How long each takes, when the page's heading follows, and when the
 * guide lights the message up.
 */
export const SENDING = { busy: 700, fade: 250, move: 1000, heading: 800, light: 1900 };

/** How the request looked in the composer, for the task page to start from. */
export type SentFrom = Keyframe;

/**
 * Between steps on one page, one thing happens at a time: the card leaves, anything new
 * arrives, and the light travels to it. Only then does the next card open.
 */
export const MOVING = { leave: 300, arrive: 600, travel: 800 };

/** How long after a step begins its card opens, when the step before was on the same page. */
export const cardDelay = ({ arrives }: { arrives?: boolean }) =>
  MOVING.leave + (arrives ? MOVING.arrive : 0) + MOVING.travel;

/**
 * The tour, in order. Each step lights up one element, marked `data-tour` with the
 * step's target, and everything a later step introduces stays hidden until then.
 */
const CONTENT = [
  {
    id: "request",
    page: "list",
    target: "composer",
    title: "Welcome to Boxes",
    body: "Let’s send a practice request together. Click the box, or press any key in it, to write one.",
    manual: true,
    bare: true,
  },
  {
    id: "repo",
    arrives: true,
    page: "list",
    target: "repo",
    title: "Pick a repository",
    body: "Each task works in one repository. This is a practice run, so nothing real is touched. Open the list and choose practice/storefront.",
    manual: true,
  },
  {
    id: "send",
    arrives: true,
    page: "list",
    target: "send",
    align: "end",
    title: "Send it off",
    body: "That’s all a task needs: what to change and where.",
    manual: true,
  },
  {
    id: "asked",
    page: "task",
    target: "asked",
    align: "end",
    title: "Your request is now a task",
    body: "Every task has a page of its own. Your request starts it off, and everything the agents say and do appears below.",
  },
  {
    id: "stages",
    arrives: true,
    page: "task",
    target: "progress",
    title: "Follow its progress here",
    body: "A task is set up, implemented, reviewed and then published as a merge request. You’ll see the stage it’s in and how long each one takes.",
    next: "Watch it work",
  },
  {
    id: "container",
    page: "task",
    target: "stage-setup",
    align: "end",
    live: true,
    title: "First, a clean machine",
    body: "Each task runs in its own isolated workspace, called a box. We start it, clone your repository and install the project’s dependencies. It’s removed when the work ends.",
  },
  {
    id: "code",
    page: "task",
    target: "stage-implement",
    align: "end",
    live: true,
    title: "An agent writes the change",
    body: "The coding agent reads the code, makes the edit and runs the project’s checks. You can watch it live or close the tab and come back later.",
  },
  {
    id: "steer",
    arrives: true,
    page: "task",
    target: "message",
    side: "top",
    title: "Change your mind any time",
    body: "Send a message while the agents work and they’ll adjust. If they need a decision from you, they’ll ask here too.",
  },
  {
    id: "review",
    page: "task",
    target: "stage-review",
    align: "end",
    live: true,
    title: "A second agent checks it",
    body: "The review agent reads the change with fresh eyes. Any problem it finds is fixed before the change reaches you.",
  },
  {
    id: "publish",
    page: "task",
    target: "stage-publish",
    align: "end",
    live: true,
    title: "Then it’s published",
    body: "Once the review passes, the change is pushed to a branch of its own and a merge request is opened for it. This takes a few seconds.",
  },
  {
    id: "result",
    arrives: true,
    page: "task",
    target: "result",
    align: "end",
    title: "You get a merge request",
    body: "The finished change is on its own branch, ready for you to read. You decide when to merge.",
  },
  {
    id: "tasks",
    page: "list",
    target: "tasks",
    side: "top",
    title: "Your tasks stay here",
    body: "Run several at once and open any of them to catch up or ask for a follow-up. Open the box dropdown on a task to see where it ran.",
  },
  {
    id: "gitlab",
    page: "list",
    target: "suggestion",
    side: "top",
    title: "Fix a merge request in one press",
    body: "When one of your open merge requests needs attention, it shows up here. Open it to read what it needs, then start a task and the agents take care of it on the same branch.",
  },
  {
    id: "ready",
    page: "list",
    target: "composer",
    title: "Your turn",
    body: "Choose a repository and describe your first change. To see this again, open your account menu and pick Take the tour.",
    next: "Start using it",
  },
] as const satisfies readonly (StepContent & { id: string })[];

export type StepId = (typeof CONTENT)[number]["id"];
interface StepContent {
  page: "list" | "task";
  target: string;
  title: string;
  body: string;
  /** The button that moves on. */
  next?: string;
  /** The person does this one: there is no button, and it ends when they have. */
  manual?: boolean;
  /** Lit up without a card: the words are for screen readers only. */
  bare?: boolean;
  /** What it lights up is new on the page, and is shown arriving first. */
  arrives?: boolean;
  side?: "top" | "bottom";
  align?: "start" | "end";
  /** The task works while this is explained, so the rest of the page stays readable. */
  live?: boolean;
}
export interface TourStep extends StepContent {
  id: StepId;
}

export const STEPS: readonly TourStep[] = CONTENT;

export type TourProgress = StepId | "done";

/** Whether `step` comes at or after `id`, so what `id` introduces can be on screen. */
export function reached(step: StepId, id: StepId): boolean {
  const order = STEPS.map((entry) => entry.id);
  return order.indexOf(step) >= order.indexOf(id);
}

/**
 * The step to show on a page. The browser's own Back and Forward can leave the saved
 * step on the other page: pick up from the nearest one that belongs here.
 */
export function stepOn(progress: TourProgress, page: TourStep["page"]): TourStep | undefined {
  const step = STEPS.find((entry) => entry.id === progress);
  if (!step || step.page === page) return step;
  const nearest = page === "list" ? "send" : reached(step.id, "tasks") ? "result" : "asked";
  return STEPS.find((entry) => entry.id === nearest);
}

export function readProgress(key: string): TourProgress {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "done") return saved;
    return STEPS.find((step) => step.id === saved)?.id ?? "request";
  } catch {
    return "request";
  }
}

export function remember(key: string, progress: TourProgress) {
  try {
    // Replays and other tabs must never undo completion.
    if (localStorage.getItem(key) !== "done") localStorage.setItem(key, progress);
  } catch {
    // The account can still remember completion when storage is unavailable.
  }
}

// The factory identifies accounts by case-insensitive email. A reset changes their UUIDs.
export function tourKey(base: string, email: string) {
  return `agent-factory.tour:${base}:${email.toLowerCase()}`;
}
