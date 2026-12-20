import type { ChatProject, TaskDto } from "@af/core/api-contract";
import { isNewResult, type SeenResults } from "@/lib/seen-results";
import { displayStatus } from "@/lib/task-list";

/** One project's chats, in the order the person sorts them. */
export interface ChatGroup {
  project: ChatProject;
  key: string;
  tasks: TaskDto[];
}

/** How the sidebar orders chats: by when they last moved, or when they were started. */
export type ChatSort = "updated" | "created";

/** The key that folds the whole Projects section away. */
export const PROJECTS_SECTION = "section:projects";

export const projectFoldKey = (project: Pick<ChatProject, "id">) => "project:" + project.id;

/** When a chat last moved: a follow-up brings an old one back to the top. */
export function lastActivity(task: Pick<TaskDto, "updatedAt" | "createdAt">): string {
  return task.updatedAt > task.createdAt ? task.updatedAt : task.createdAt;
}

/**
 * The person's projects, each with its chats, including empty ones, and every other chat
 * in one list of recents. Chats are newest first by `sort`. A chat in a project that no
 * longer exists is a recent one. A task that arrives twice, across a page boundary or
 * from a live update, is listed once, as it was last told.
 */
export function sidebarChats(
  tasks: readonly TaskDto[],
  projects: readonly ChatProject[] = [],
  sort: ChatSort = "updated",
): { projects: ChatGroup[]; recents: TaskDto[] } {
  const unique = new Map<string, TaskDto>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (!previous || previous.updatedAt < task.updatedAt) unique.set(task.id, task);
  }
  const folders = new Map<string, ChatGroup>(
    projects.map((project) => [project.id, { key: projectFoldKey(project), project, tasks: [] }]),
  );
  const when = sort === "created" ? (task: TaskDto) => task.createdAt : lastActivity;
  const newestFirst = [...unique.values()].sort((a, b) => when(b).localeCompare(when(a)));
  const recents: TaskDto[] = [];
  for (const task of newestFirst) {
    const folder = task.projectId && folders.get(task.projectId);
    if (folder) folder.tasks.push(task);
    else recents.push(task);
  }
  return { projects: [...folders.values()], recents };
}

/** What a chat's row says about it at a glance. */
export type ChatState =
  | "needs-you"
  | "waiting"
  | "working"
  | "queued"
  | "new-result"
  | "new-failure"
  | "failed"
  | "cancelled"
  | "done";

export const CHAT_STATE_LABEL: Record<ChatState, string> = {
  "needs-you": "Needs your answer",
  waiting: "Waiting for an answer",
  working: "Working",
  queued: "Waiting to start",
  "new-result": "New result",
  "new-failure": "Failed",
  failed: "Failed",
  cancelled: "Cancelled",
  done: "Done",
};

/** `open`: the chat on screen, whose result the person is reading right now. */
export function chatState(task: TaskDto, seen: SeenResults, open: boolean): ChatState {
  const status = displayStatus(task);
  if (status === "awaiting_input") return task.mine ? "needs-you" : "waiting";
  if (status === "running") return "working";
  if (status === "queued") return "queued";
  const unseen = !open && isNewResult(task, seen);
  if (status === "failed") return unseen ? "new-failure" : "failed";
  if (status === "cancelled") return "cancelled";
  return unseen ? "new-result" : "done";
}

/** A row's age in as few characters as say it: "now", "5m", "3h", "2d", "4w". */
export function shortAge(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}

/** What the person chose for the sidebar, kept in this browser. */
export interface SidebarPrefs {
  /** Closed all the way, where it would sit beside the page. */
  collapsed: boolean;
  /** Projects whose chats are folded away, and the Projects section itself. */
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
            ? saved.folded.filter((entry): entry is string => typeof entry === "string")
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
