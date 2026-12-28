import type { Project, TaskDto } from "@af/core/api-contract";
import { isMarkedUnread, isNewResult, type SeenResults } from "@/lib/seen-results";

/** The chats of one project. */
export interface ChatGroup {
  /** Missing while the list of projects is on its way and no chat can tell it. */
  name: string | undefined;
  key: string;
  project: Project | undefined;
  tasks: TaskDto[];
}

/** How the sidebar orders chats: by when they last moved, or when they were started. */
export type ChatSort = "updated" | "created";

export const PROJECTS_SECTION = "section:projects";
const projectKey = (id: string) => "project:" + id;
export const OTHER_SECTION = "section:other";

/** When a chat last moved: a follow-up brings an old one back to the top. */
export function lastActivity(task: Pick<TaskDto, "updatedAt" | "createdAt">): string {
  return task.updatedAt > task.createdAt ? task.updatedAt : task.createdAt;
}

/** Each chat once, as it was last told: it can arrive twice, across pages or with an update. */
function latest(tasks: readonly TaskDto[]): Map<string, TaskDto> {
  const unique = new Map<string, TaskDto>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (!previous || previous.updatedAt < task.updatedAt) unique.set(task.id, task);
  }
  return unique;
}

/**
 * Chats apart from the sub-agents they started, which are no chats of their own in the
 * list. One whose chat is not listed is left out.
 */
export function nestAgents(tasks: readonly TaskDto[]): {
  chats: TaskDto[];
  agents: Map<string, TaskDto[]>;
} {
  const unique = latest(tasks);
  const chats: TaskDto[] = [];
  const agents = new Map<string, TaskDto[]>();
  for (const task of unique.values()) {
    // Under the chat at the top, should a sub-agent ever have started one of its own.
    let top = task;
    const seen = new Set<string>();
    while (top.agent && !seen.has(top.id)) {
      seen.add(top.id);
      const parent = unique.get(top.agent.parentId);
      if (!parent) break;
      top = parent;
    }
    if (!task.agent) chats.push(task);
    else if (!top.agent) agents.set(top.id, [...(agents.get(top.id) ?? []), task]);
  }
  return { chats, agents };
}

/**
 * Chats by the project they belong to now, whatever they were launched with. Until the list
 * of projects arrives, a chat's own launch settings can still name its project. Once it has,
 * the chats of a project that is gone are ordinary chats.
 * Groups with chats come first, ordered by their first chat in the chosen sort. Projects
 * without chats follow, in the order they are listed.
 */
export function sidebarChats(
  tasks: readonly TaskDto[],
  listed: readonly Project[] | undefined,
  sort: ChatSort = "updated",
): { projects: ChatGroup[]; other: TaskDto[] } {
  const unique = latest(tasks);
  const known = new Map(listed?.map((project) => [project.id, project]));
  const groups = new Map<string, ChatGroup>();
  const when = sort === "created" ? (task: TaskDto) => task.createdAt : lastActivity;
  const newestFirst = [...unique.values()].sort((a, b) => when(b).localeCompare(when(a)));
  const other: TaskDto[] = [];
  for (const task of newestFirst) {
    const { projectId: id, environment } = task;
    if (!id || (listed && !known.has(id))) {
      other.push(task);
      continue;
    }
    const project = known.get(id);
    const group = groups.get(id) ?? {
      key: projectKey(id),
      project,
      name: project?.name,
      tasks: [],
    };
    group.name ??= environment?.id === id ? environment.name : undefined;
    group.tasks.push(task);
    groups.set(id, group);
  }
  for (const project of listed ?? [])
    if (!groups.has(project.id))
      groups.set(project.id, {
        key: projectKey(project.id),
        project,
        name: project.name,
        tasks: [],
      });
  return { projects: [...groups.values()], other };
}

/** What a chat's row says about it at a glance. Only a side chat can be `needs-you`. */
export type ChatState =
  | "needs-you"
  | "plan-ready"
  | "working"
  | "queued"
  | "new-result"
  | "new-failure"
  | "failed"
  | "cancelled"
  | "done";

export const CHAT_STATE_LABEL: Record<ChatState, string> = {
  "needs-you": "Needs your answer",
  "plan-ready": "Plan ready for review",
  working: "Working",
  queued: "Waiting to start",
  "new-result": "New result",
  "new-failure": "Failed",
  failed: "Failed",
  cancelled: "Cancelled",
  done: "Done",
};

/** `open`: the chat on screen, whose result is being read right now unless marked unread since. */
export function chatState(task: TaskDto, seen: SeenResults, open: boolean): ChatState {
  const { status } = task;
  if (status === "running") return "working";
  if (status === "queued") return "queued";
  // It waits for a decision, also once the plan has been read.
  if (task.planReady) return "plan-ready";
  // A sub-agent reports to the chat that started it, so its result is news there, never here.
  const unseen = !task.agent && (!open || isMarkedUnread(task.id, seen)) && isNewResult(task, seen);
  if (status === "failed") return unseen ? "new-failure" : "failed";
  if (status === "cancelled") return "cancelled";
  return unseen ? "new-result" : "done";
}

/** What a folded group says for the chats in it, the most pressing first. */
const PRESSING: readonly ChatState[] = [
  "needs-you",
  "plan-ready",
  "new-failure",
  "new-result",
  "working",
  "queued",
  "failed",
];

/** The state that speaks for all of these chats, or nothing where none is worth a glance. */
export function pressingState(states: Iterable<ChatState>): ChatState | undefined {
  const present = new Set(states);
  return PRESSING.find((state) => present.has(state));
}

/**
 * What a chat's row says for itself and the sub-agents it started, which have no rows. Only
 * those still at it count: how one ended is for its chat to deal with.
 */
export function familyState(own: ChatState, agents: readonly TaskDto[]): ChatState {
  // A sub-agent's result is never news, so what has been seen does not matter.
  const active = agents
    .map((agent) => chatState(agent, { since: "", seen: {} }, false))
    .filter((state) => state !== "failed");
  return pressingState([own, ...active]) ?? own;
}

/** What the person chose for the sidebar, kept in this browser. */
export interface SidebarPrefs {
  /** Closed all the way, where it would sit beside the page. */
  collapsed: boolean;
  /** Folded projects and sections. */
  folded: string[];
  sort: ChatSort;
}

const DEFAULT_PREFS: SidebarPrefs = { collapsed: false, folded: [], sort: "updated" };

export const sidebarKey = (base: string, user: string) => `agent-factory.sidebar:${base}:${user}`;

export function readSidebarPrefs(key: string): SidebarPrefs {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object")
      return {
        collapsed: "collapsed" in saved && saved.collapsed === true,
        folded:
          "folded" in saved && Array.isArray(saved.folded)
            ? saved.folded
                .filter((entry): entry is string => typeof entry === "string")
                // Projects were environments before, under the same IDs.
                .map((entry) => entry.replace(/^(section:)?environment/, "$1project"))
            : [],
        sort: "sort" in saved && saved.sort === "created" ? "created" : "updated",
      };
  } catch {
    // Storage is off or holds something else: the sidebar opens as it does the first time.
  }
  return DEFAULT_PREFS;
}

export function saveSidebarPrefs(key: string, prefs: SidebarPrefs) {
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    // The choice still holds until the page is left.
  }
}

/** A row of the sidebar: a link or a button, full width, with its icon in front. */
export const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
