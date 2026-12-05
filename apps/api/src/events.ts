import type { TaskStore } from "@af/core";

/**
 * One database LISTEN connection per API process, fanned out in memory to the
 * streams that care about a task. A notice carries no data: it only tells a stream
 * to read forward from its cursor, so a missed or duplicated notice is harmless.
 */
export class EventHub {
  private readonly listeners = new Map<string, Set<() => void>>();
  private unsubscribe: (() => Promise<void>) | null = null;

  async start(store: Pick<TaskStore, "onEvent">): Promise<void> {
    this.unsubscribe = await store.onEvent(({ taskId }) => {
      for (const listener of this.listeners.get(taskId) ?? []) listener();
    });
  }

  subscribe(taskId: string, listener: () => void): () => void {
    let set = this.listeners.get(taskId);
    if (!set) this.listeners.set(taskId, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(taskId);
    };
  }

  async stop(): Promise<void> {
    await this.unsubscribe?.();
    this.unsubscribe = null;
    this.listeners.clear();
  }
}
