import { isAbortError, listAllEvents } from "@af/client/browser";
import type { EventDto } from "@af/core/api-contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { applyEvent, emptyActivity, type Activity } from "@/lib/activity";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

export interface TaskEvents {
  taskId: string;
  events: EventDto[];
  activity: Activity;
  /** True until the history so far has been read. */
  loading: boolean;
  error: string | null;
}

/** Events after which the task row itself has changed. */
const TASK_CHANGED = new Set<string>([
  "task.status",
  "repo.resolved",
  "input.requested",
  "input.answered",
  "user.message",
  "review.round",
  "pr.opened",
  "pr.updated",
  "branch.pushed",
  "task.completed",
  "task.failed",
  "task.cancelled",
]);

function initial(taskId: string): TaskEvents {
  return { taskId, events: [], activity: emptyActivity(), loading: true, error: null };
}

const POLL_MS = 4000;

/**
 * A task's history, then its events as they happen. The stream reconnects by
 * itself and stays open on a stopped task, so a follow-up message shows up too.
 *
 * `poll`: ask every few seconds instead. For a list: a browser opens only six
 * connections to a host, and a stream per entry would leave none for anything else.
 */
export function useTaskEvents(taskId: string, { poll = false } = {}): TaskEvents {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const [state, setState] = useState<TaskEvents>(() => initial(taskId));

  useEffect(() => {
    const abort = new AbortController();
    const events: EventDto[] = [];
    let activity = emptyActivity();
    let last = 0;
    let frame = 0;
    let live = false;

    // A replay is thousands of events: render once per frame, not once per event.
    const flush = () => {
      frame = 0;
      if (abort.signal.aborted) return;
      setState({ taskId, events: events.slice(), activity, loading: !live, error: null });
    };
    const push = (event: EventDto) => {
      if (event.seq <= last) return;
      last = event.seq;
      events.push(event);
      activity = applyEvent(activity, event);
      if (live) {
        if (TASK_CHANGED.has(event.type))
          void queryClient.invalidateQueries({ queryKey: ["tasks"] });
        if (frame === 0) frame = requestAnimationFrame(flush);
      }
    };

    void (async () => {
      try {
        for (const event of await listAllEvents(client, taskId)) push(event);
        live = true;
        flush();
        while (poll) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          if (abort.signal.aborted) return;
          // One that fails is made up for by the next: it asks from the same place.
          const news = await listAllEvents(client, taskId, last).catch(() => []);
          for (const event of news) push(event);
        }
        for await (const event of client.streamEvents(taskId, {
          after: last,
          signal: abort.signal,
        })) {
          push(event);
        }
      } catch (error) {
        if (abort.signal.aborted || isAbortError(error)) return;
        setState((current) => ({ ...current, loading: false, error: errorMessage(error) }));
      }
    })();

    return () => {
      abort.abort();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [client, queryClient, taskId, poll]);

  // Another task's events must never be shown under this one, even for a frame.
  return state.taskId === taskId ? state : initial(taskId);
}
