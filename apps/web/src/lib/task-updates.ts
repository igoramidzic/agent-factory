import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskUpdate } from "@af/core/api-contract";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { isActive } from "./task-list";

export const PAGE_SIZE = 50;
export type TaskPage = ListTasksResponse & { beforeNext?: string };
type Pages = InfiniteData<TaskPage>;
type Change = Exclude<TaskUpdate, { kind: "sync" }>;

/** Keep the original server cursor even if the last row disappears. New tasks
 * go on the first page. Older follow-ups stay visible beyond loaded history. */
export function patchPages(data: Pages, change: Change): Pages {
  const id = change.kind === "upsert" ? change.task.id : change.id;
  let found = false;
  const patch = (tasks: TaskDto[]) => {
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) return tasks;
    found = true;
    if (change.kind === "deleted") return tasks.toSpliced(index, 1);
    const current = tasks[index]!;
    if (change.kind === "activity")
      return tasks.toSpliced(index, 1, { ...current, activity: change.activity });
    if (current.updatedAt > change.task.updatedAt) return tasks;
    const task = change.task;
    if (task.archivedAt) return tasks.toSpliced(index, 1);
    // Mutation responses lack the activity snapshot sent by the stream.
    return tasks.toSpliced(
      index,
      1,
      task.activity === undefined && task.status === current.status
        ? { ...task, activity: current.activity }
        : task,
    );
  };
  const pages = data.pages.map((page) => ({
    ...page,
    tasks: patch(page.tasks),
    ...(page.olderActive && { olderActive: patch(page.olderActive) }),
  }));
  const first = pages[0];
  if (!found && first && change.kind === "upsert" && !change.task.archivedAt) {
    const task = change.task;
    const last = pages.at(-1)?.beforeNext;
    if (last && task.createdAt < last) {
      if (!isActive(task)) return data;
      first.olderActive = [task, ...(first.olderActive ?? [])];
    } else {
      // Keep the loaded window bounded even on a dashboard open all day.
      let carry: TaskDto | undefined = task;
      for (const page of pages) {
        const rows: TaskDto[] = [carry, ...page.tasks].sort(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
        );
        page.tasks = rows.slice(0, PAGE_SIZE);
        carry = rows[PAGE_SIZE];
        if (!carry) break;
        page.beforeNext = page.tasks.at(-1)!.createdAt;
      }
      if (carry && isActive(carry) && !first.olderActive?.some((t) => t.id === carry.id)) {
        first.olderActive = [...(first.olderActive ?? []), carry];
      }
    }
  } else if (!found) return data;
  return { ...data, pages };
}

/** Queue changes behind an in-flight snapshot or next page. Otherwise its
 * older response can overwrite the change, even on the very first load. */
export function applyTaskChange(cache: QueryClient, change: Change) {
  const { id, mine } = change.kind === "upsert" ? change.task : change;
  if (!mine) return;
  const list = ["tasks", "all", "mine"];
  const detail = ["tasks", "detail", id];
  for (const key of change.kind === "activity" ? [list] : [list, detail]) {
    const query = cache.getQueryCache().find({ queryKey: key, exact: true });
    // A sync invalidates unmounted history for its next visit. A partial update
    // must not mark that stale snapshot fresh before then.
    if (!query || (query.state.isInvalidated && !query.isActive())) continue;
    const apply = () => {
      if (cache.getQueryCache().get(query.queryHash) !== query) return;
      // Once archived, the row is gone. The open chat's detail still tells us
      // whether an update arriving after archive or Undo is out of date.
      if (change.kind === "upsert") {
        const current = cache.getQueryData<TaskDetailDto>(detail);
        if (current && current.updatedAt > change.task.updatedAt) return;
      }
      if (key === list) {
        cache.setQueryData<Pages>(key, (data) => data && patchPages(data, change));
      } else if (change.kind === "deleted") {
        void cache.invalidateQueries({ queryKey: key });
      } else if (change.kind === "upsert") {
        cache.setQueryData<TaskDetailDto>(key, change.task);
      }
    };
    if (query.state.fetchStatus === "fetching" && query.promise)
      void query.promise.then(apply, apply);
    else apply();
  }
}
