import type { ListedTask, TaskNotice, TaskStore, TaskUpdate, TaskDetailDto } from "@af/core";
import { taskActivity } from "./dto";

type Subscriber = { userId: string; close: () => void; send: (update: TaskUpdate) => void };

/** One database LISTEN connection per process. Detail streams replay by cursor.
 * List streams share one projection per changed task, independent of viewer count.
 * A lost LISTEN connection forces a fresh snapshot on every list stream. */
export class EventHub {
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly subscribers = new Set<Subscriber>();
  private readonly pending = new Map<string, Extract<TaskNotice, { id: string }>>();
  private timer?: NodeJS.Timeout;
  private readonly unsubscribe: (() => Promise<void>)[] = [];

  constructor(
    private readonly store: TaskStore,
    private readonly shared: boolean,
    private readonly project: (task: ListedTask) => Promise<TaskDetailDto>,
    private readonly log: (error: unknown) => void,
  ) {}

  async start(): Promise<void> {
    this.unsubscribe.push(
      await this.store.onEvent(({ taskId }) => {
        for (const listener of this.listeners.get(taskId) ?? []) listener();
      }),
    );
    this.unsubscribe.push(
      await this.store.onTaskChange((notice) => {
        if (!notice || "reauthenticate" in notice) {
          // A listener outage could have missed a revocation as well as a task.
          // Reopen the HTTP streams to check credentials and resume from storage.
          for (const sub of this.subscribers) {
            if (!notice || sub.userId === notice.reauthenticate) sub.close();
          }
          if (!notice)
            for (const group of this.listeners.values()) for (const wake of group) wake();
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
        (t) =>
          (this.shared || owners.has(t.requesterId)) &&
          (t.status === "queued" || t.status === "running"),
      );
      const summaries = await taskActivity(
        this.store,
        active.map((t) => t.id),
      );
      for (const { id, activity, deletedByOwner, private: privateTask } of batch) {
        const task = byId.get(id);
        const owner = task?.requesterId ?? deletedByOwner;
        if (!owner) continue; // Its delete notice follows.
        const viewers = viewersAtRead.filter(
          (sub) =>
            (this.shared && !privateTask && task?.options.workflow !== "conversation") ||
            sub.userId === owner,
        );
        if (!viewers.length) continue;
        const events = summaries.get(id) ?? [];
        const row = task && !activity ? await this.project(task) : null;
        for (const sub of viewers) {
          if (!this.subscribers.has(sub)) continue;
          const mine = sub.userId === owner;
          if (!task) sub.send({ kind: "deleted", id, mine });
          else if (row) sub.send({ kind: "upsert", task: { ...row, mine, activity: events } });
          else sub.send({ kind: "activity", id, mine, activity: events });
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

  watch(sub: Subscriber) {
    this.subscribers.add(sub);
    return () => this.subscribers.delete(sub);
  }

  subscribe(taskId: string, listener: () => void): () => void {
    let set = this.listeners.get(taskId);
    if (!set) {
      set = new Set();
      this.listeners.set(taskId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(taskId);
    };
  }

  async stop(): Promise<void> {
    for (const off of this.unsubscribe) await off();
    clearTimeout(this.timer);
    this.pending.clear();
    this.subscribers.clear();
    this.listeners.clear();
  }
}
