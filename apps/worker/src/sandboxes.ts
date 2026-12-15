/**
 * Sandboxes carry the task they serve and the worker that made them, so that a
 * sandbox whose worker is gone can be found and removed. A worker that dies (a
 * deploy, a crash) cannot destroy its sandboxes itself, and its task, requeued,
 * gets a new sandbox under the same task id: only the worker tells them apart.
 */

import { TASK_LABEL, type SandboxAbandoned, type SandboxProvider, type TaskStore } from "@af/core";

export const WORKER_LABEL = "agent-factory.worker";

/** `provider`, with every sandbox it creates labelled as made by `workerId`. */
export function labelledByWorker(provider: SandboxProvider, workerId: string): SandboxProvider {
  return {
    id: provider.id,
    ...(provider.ignoresImages ? { ignoresImages: true } : {}),
    create: (spec) =>
      provider.create({ ...spec, labels: { ...spec.labels, [WORKER_LABEL]: workerId } }),
    cleanup: (olderThanMs, abandoned) => provider.cleanup(olderThanMs, abandoned),
    ...(provider.list ? { list: () => provider.list?.() ?? Promise.resolve([]) } : {}),
    ...(provider.remove ? { remove: (id) => provider.remove?.(id) ?? Promise.resolve(false) } : {}),
  };
}

/**
 * A sandbox is abandoned once the worker that made it no longer holds its task:
 * the task finished, failed, waits on a person, or went to another worker after
 * this one stopped answering. While it holds the task the sandbox stays, however
 * long that takes. Sandboxes without both labels are left to the age limit. `graceMs` covers a pipeline that has just let go of its
 * task and is still destroying the sandbox itself.
 */
export function abandonedWhenUnleased(
  store: Pick<TaskStore, "holdsLease">,
  graceMs: number,
): SandboxAbandoned {
  return async (labels, ageMs) => {
    const task = labels[TASK_LABEL];
    const worker = labels[WORKER_LABEL];
    if (!task || !worker) return undefined;
    if (ageMs < graceMs) return false;
    return !(await store.holdsLease(task, worker));
  };
}
