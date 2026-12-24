import type { TaskDto } from "@af/core/api-contract";

type Status = TaskDto["status"];
type TaskLike = Pick<TaskDto, "id" | "title" | "status" | "mine" | "agent">;

/** The states of one's own task worth telling them about. */
export const NOTIFY_STATUSES: readonly Status[] = ["completed", "failed", "awaiting_input"];

/** A change worth telling the person about. */
export interface TaskAlert {
  id: string;
  status: Status;
  title: string;
  body: string;
}

/** Whether the task is the person's own and waits on their answer. */
export function needsYou(task: Pick<TaskDto, "status" | "mine">): boolean {
  return task.status === "awaiting_input" && task.mine;
}

/** A sub-agent answers to the chat that started it, which is the one that counts. */
export function countNeedsYou(
  tasks: readonly Pick<TaskDto, "status" | "mine" | "agent">[],
): number {
  return tasks.filter((task) => !task.agent && needsYou(task)).length;
}

/** Each task's status, by id: what the next poll is compared with. */
export function statusSnapshot(tasks: readonly TaskLike[]): Map<string, Status> {
  return new Map(tasks.map((task) => [task.id, task.status]));
}

function alertFor(task: TaskLike): TaskAlert {
  const { id, status, title } = task;
  if (status === "awaiting_input") {
    return { id, status, title: "A task needs your answer", body: title };
  }
  if (status === "failed") return { id, status, title: "A task failed", body: title };
  return { id, status, title: "A task is done", body: title };
}

/**
 * What changed between two polls that the person should hear about: their own tasks
 * that moved into done, failed or needs-you. With no earlier poll (the first load) there
 * is nothing to tell, and a task not seen before is not news either: only a change seen
 * while the app is open counts. A sub-agent's changes are told in the chat that started it,
 * so they are never news of their own.
 */
export function taskAlerts(
  previous: ReadonlyMap<string, Status> | null,
  tasks: readonly TaskLike[],
): TaskAlert[] {
  if (!previous) return [];
  return tasks
    .filter((task) => {
      if (!task.mine || task.agent || !NOTIFY_STATUSES.includes(task.status)) return false;
      const before = previous.get(task.id);
      return before !== undefined && before !== task.status;
    })
    .map(alertFor);
}

/** Visiting the list acknowledges everything. A detail page only covers its own task. */
export function unreadTaskIds(
  unread: ReadonlySet<string>,
  alerts: readonly TaskAlert[],
  onList: boolean,
  openTaskId?: string,
): ReadonlySet<string> {
  if (onList) return unread.size ? new Set<string>() : unread;
  if (!alerts.length && !(openTaskId && unread.has(openTaskId))) return unread;
  const next = new Set(unread);
  for (const alert of alerts) next.add(alert.id);
  if (openTaskId) next.delete(openTaskId);
  return next;
}

/** The page title with the count of tasks that need the person in front. */
export function titleWithCount(base: string, count: number): string {
  return count > 0 ? `(${count}) ${base}` : base;
}

/** One notification per task: a newer one replaces the older. */
export function notificationTag(id: string): string {
  return `agent-factory.task.${id}`;
}

// The browser side: what the person chose, and what the browser allows.

const PREF_KEY = "agent-factory.notifications";

/** Whether the person turned browser notifications on here. */
export function readNotifyPref(): boolean {
  try {
    return window.localStorage.getItem(PREF_KEY) === "on";
  } catch {
    return false;
  }
}

export function writeNotifyPref(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(PREF_KEY, "on");
    else window.localStorage.removeItem(PREF_KEY);
  } catch {
    // Storage is off (private mode): the choice lasts until the tab closes.
  }
}

export type NotifyPermission = NotificationPermission | "unsupported";

export function notifyPermission(): NotifyPermission {
  return typeof window !== "undefined" && "Notification" in window
    ? Notification.permission
    : "unsupported";
}

/** Notifications can be shown: the browser allows them and the person turned them on. */
export function notifyEnabled(): boolean {
  return notifyPermission() === "granted" && readNotifyPref();
}
