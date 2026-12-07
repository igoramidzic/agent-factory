import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { TERMINAL_STATUSES } from "@af/core/domain";
import type { AgentFactoryClient } from "./client";

const STOP_EVENTS = new Set<string>([
  "input.requested",
  "task.completed",
  "task.failed",
  "task.cancelled",
]);

const STOP_STATUSES = new Set<string>([...TERMINAL_STATUSES, "awaiting_input"]);

export function isStopStatus(status: string): boolean {
  return STOP_STATUSES.has(status);
}

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** Whether an event suggests the task stopped; always confirm with `getTask`. */
function suggestsStop(event: EventDto): boolean {
  if (STOP_EVENTS.has(event.type)) return true;
  if (event.type === "task.status") {
    const status = event.payload["status"];
    return typeof status === "string" && isStopStatus(status);
  }
  return false;
}

/** Every event after `after`, paged, for replay and tailing. */
export async function listAllEvents(
  client: AgentFactoryClient,
  taskId: string,
  after = 0,
): Promise<EventDto[]> {
  const pageSize = 500;
  const all: EventDto[] = [];
  let cursor = after;
  for (;;) {
    const { events } = await client.listEvents(taskId, { after: cursor, limit: pageSize });
    all.push(...events);
    const lastEvent = events[events.length - 1];
    if (!lastEvent || events.length < pageSize) return all;
    cursor = lastEvent.seq;
  }
}

export interface FollowOptions {
  after?: number | undefined;
  signal?: AbortSignal | undefined;
  onEvent: (event: EventDto) => void;
}

/**
 * Streams until the task is terminal or waiting for the user, then returns it.
 * Events are hints, not truth: a replayed `input.requested` may already be answered,
 * so each candidate stop is confirmed against the task row before returning.
 * Rejects with an AbortError when the caller aborts.
 */
export async function followTask(
  client: AgentFactoryClient,
  taskId: string,
  options: FollowOptions,
): Promise<TaskDetailDto> {
  const after = options.after ?? 0;

  // A task that is already stopped emits no further events, so a stream would hang.
  const initial = await client.getTask(taskId);
  if (isStopStatus(initial.status)) {
    for (const event of await listAllEvents(client, taskId, after)) options.onEvent(event);
    return initial;
  }

  const stop = new AbortController();
  const onAbort = () => stop.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  // An abort that arrived during the request above fired before anyone listened.
  if (options.signal?.aborted) stop.abort();
  try {
    for await (const event of client.streamEvents(taskId, { after, signal: stop.signal })) {
      options.onEvent(event);
      if (!suggestsStop(event)) continue;
      const task = await client.getTask(taskId);
      if (isStopStatus(task.status)) return task;
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    stop.abort();
  }
  const aborted = new Error("Aborted");
  aborted.name = "AbortError";
  throw aborted;
}
