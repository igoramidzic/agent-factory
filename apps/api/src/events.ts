import type { ListedTask, TaskNotice, TaskUpdate, TaskDetailDto } from "@af/core";
import type { PgStore } from "@af/db";
import { taskActivity } from "./dto";

/** Closing one makes its client connect again, which checks who that is. */
type Stream = { userId: string; close: () => void };
type ListStream = Stream & { send: (update: TaskUpdate) => void };
type TaskStream = Stream & { wake: () => void };

/** Tabs from before 2026-12-26 refuse a change that does not say it is theirs. */
const FOR_OLDER_CLIENTS = { mine: true };

/** One database LISTEN connection per process. Task streams replay by cursor.
 * List streams share one projection per changed task, independent of viewer count.
 * A lost LISTEN connection closes every stream. A list then starts with a fresh snapshot. */
export class EventHub {
  /** By the task they follow. */
  private readonly followers = new Map<string, Set<TaskStream>>();
  private readonly subscribers = new Set<ListStream>();
  private readonly pending = new Map<string, Extract<TaskNotice, { id: string }>>();
  private timer?: NodeJS.Timeout;
  private readonly unsubscribe: (() => Promise<void>)[] = [];

  constructor(
    private readonly store: PgStore,
    private readonly project: (task: ListedTask) => Promise<TaskDetailDto>,
    private readonly log: (error: unknown) => void,
  ) {}

  async start(): Promise<void> {
    this.unsubscribe.push(
      await this.store.onEvent(({ taskId }) => {
        for (const stream of this.followers.get(taskId) ?? []) stream.wake();
      }),
    );
    this.unsubscribe.push(
      await this.store.onTaskChange((notice) => {
        if (!notice || "reauthenticate" in notice) {
          // A listener outage could have missed a revocation as well as a task.
          // Reopen the HTTP streams to check credentials and resume from storage.
          const streams = [this.subscribers, ...this.followers.values()].flatMap(
            (group): Stream[] => [...group],
          );
          for (const stream of streams)
            if (!notice || stream.userId === notice.reauthenticate) stream.close();
          return;
        }
        if (!this.subscribers.size) return;
        // A row change includes activity, so it wins over activity alone.
        if (!notice.activity || !this.pending.has(notice.id)) this.pending.set(notice.id, notice);
        if (!this.timer) this.schedule();
      }),
    );
  }

  private schedule() {
    this.timer = setTimeout(() => {
      void this.flush();
    }, 100);
  }

  private async flush() {
    const batch = [...this.pending.values()];
    this.pending.clear();
    try {
      if (!this.subscribers.size) return;
      const viewersAtRead = [...this.subscribers];
      const ids = batch.filter((n) => !n.deletedByOwner).map((n) => n.id);
      const tasks = await this.store.listTasksById(ids);
      const byId = new Map(tasks.map((task) => [task.id, task]));
      const owners = new Set(viewersAtRead.map((sub) => sub.userId));
      const active = tasks.filter(
        (t) => owners.has(t.requesterId) && (t.status === "queued" || t.status === "running"),
      );
      const summaries = await taskActivity(
        this.store,
        active.map((t) => t.id),
      );
      for (const { id, activity, deletedByOwner } of batch) {
        const task = byId.get(id);
        const owner = task?.requesterId ?? deletedByOwner;
        if (!owner) continue; // Its delete notice follows.
        const viewers = viewersAtRead.filter((sub) => sub.userId === owner);
        if (!viewers.length) continue;
        const events = summaries.get(id) ?? [];
        const row = task && !activity ? await this.project(task) : null;
        for (const sub of viewers) {
          if (!this.subscribers.has(sub)) continue;
          if (!task) sub.send({ kind: "deleted", id, ...FOR_OLDER_CLIENTS });
          else if (row) sub.send({ kind: "upsert", task: { ...row, activity: events } });
          else sub.send({ kind: "activity", id, activity: events, ...FOR_OLDER_CLIENTS });
        }
      }
    } catch (error) {
      this.log(error);
      for (const sub of this.subscribers) sub.send({ kind: "sync" });
    } finally {
      delete this.timer;
      if (this.pending.size) this.schedule();
    }
  }

  watch(stream: ListStream) {
    this.subscribers.add(stream);
    return () => this.subscribers.delete(stream);
  }

  follow(taskId: string, stream: TaskStream): () => void {
    const group = this.followers.get(taskId) ?? new Set();
    this.followers.set(taskId, group.add(stream));
    return () => {
      group.delete(stream);
      if (!group.size) this.followers.delete(taskId);
    };
  }

  async stop(): Promise<void> {
    for (const off of this.unsubscribe) await off();
    clearTimeout(this.timer);
    this.pending.clear();
    this.subscribers.clear();
    this.followers.clear();
  }
}
