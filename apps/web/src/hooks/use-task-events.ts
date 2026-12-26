import { useQueryClient } from "@tanstack/react-query";
import { isAbortError, listAllEvents } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { useEffect, useState } from "react";
import { taskChangesKey } from "@/hooks/use-changes";
import { applyEvent, emptyActivity, type Activity } from "@/lib/activity";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

export interface TaskEvents {
  taskId: string;
  events: EventDto[];
  activity: Activity;
  /** True until the history so far has been read. */
  loading: boolean;
  error: string | null;
}

function initial(taskId: string): TaskEvents {
  return { taskId, events: [], activity: emptyActivity(), loading: true, error: null };
}

/** The detail timeline has its own replayable stream. List rows use the shared feed. */
export function useTaskEvents(taskId: string): TaskEvents {
  const { client } = useSession();
  const cache = useQueryClient();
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
      if (live && event.type === "agent.tool" && event.payload["memory"])
        void cache.invalidateQueries({ queryKey: ["memories"] });
      // The agent did what it had proposed: the Jira demo board or the skills are other ones now.
      if (live && event.type === "agent.tool" && event.payload["tool"] === "carry_out")
        for (const changed of ["jira", "skills"])
          void cache.invalidateQueries({ queryKey: [changed] });
      // From here on the chat is on a branch, and may already have a request.
      if (live && event.type === "agent.tool" && event.payload["tool"] === "open_request")
        void cache.invalidateQueries({ queryKey: taskChangesKey(taskId) });
      events.push(event);
      activity = applyEvent(activity, event);
      if (live && frame === 0) frame = requestAnimationFrame(flush);
    };

    void (async () => {
      try {
        for (const event of await listAllEvents(client, taskId)) push(event);
        live = true;
        flush();
        for await (const event of client.streamEvents(taskId, {
          after: last,
          signal: abort.signal,
        })) {
          push(event);
        }
      } catch (error) {
        if (abort.signal.aborted || isAbortError(error)) return;
        // Publish any buffered events with the error. A pending frame would clear it.
        if (frame !== 0) cancelAnimationFrame(frame);
        setState({ taskId, events, activity, loading: false, error: errorMessage(error) });
      }
    })();

    return () => {
      abort.abort();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [cache, client, taskId]);

  // Another task's events must never be shown under this one, even for a frame.
  return state.taskId === taskId ? state : initial(taskId);
}

/** The task's status once such an event has been taken in, for the ones that settle it. */
function statusAfter({ type, payload }: EventDto) {
  if (type === "task.status") return payload.status;
  if (type === "execution") return payload.phase === "queued" ? "queued" : "running";
  if (type === "publication" || type === "repo.resolved") return undefined;
  return type.slice("task.".length);
}

/**
 * The last event that moved a chat on. The detail stream can outrun the shared list snapshot,
 * particularly after reconnecting, so the task is read again for each. Output chunks are none.
 */
export function useTaskTransition(
  id: string,
  task: TaskDetailDto | undefined,
  events: readonly EventDto[],
): EventDto | undefined {
  const { client } = useSession();
  const cache = useQueryClient();
  const transition =
    task?.workflow === "conversation"
      ? events.findLast(
          ({ type, payload }) =>
            ["task.completed", "task.failed", "task.cancelled", "task.status"].includes(type) ||
            // The agent can attach the working repository partway through a turn.
            (type === "repo.resolved" && !task.repo) ||
            (type === "publication" && !payload.progress) ||
            (type === "execution" && ["queued", "provisioning"].includes(String(payload.phase))),
        )
      : undefined;
  useEffect(() => {
    if (!transition) return;
    const expected = statusAfter(transition);
    const cached = cache.getQueryData<{ status: string }>(["tasks", "detail", id]);
    if (expected && cached?.status === expected) return;
    const controller = new AbortController();
    void client
      .getTask(id)
      .then((task) => {
        if (!controller.signal.aborted) applyTaskChange(cache, { kind: "upsert", task });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [id, transition, cache, client]);
  return transition;
}
