import { useQueryClient } from "@tanstack/react-query";
import { isAbortError, listAllEvents } from "@af/client/browser";
import type { EventDto } from "@af/core/api-contract";
import { useEffect, useState } from "react";
import { taskChangesKey } from "@/hooks/use-changes";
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
      // A reply about a change can be sent once that is published.
      if (live && ["task.status", "task.completed", "publication"].includes(event.type))
        void cache.invalidateQueries({ queryKey: ["plugin-actions", taskId] });
      // Chosen here or in another tab, its buttons go and what comes of it is shown.
      if (live && event.type === "draft.confirmed")
        for (const drafts of ["plugin-actions", "skill-drafts"])
          void cache.invalidateQueries({ queryKey: [drafts, taskId] });
      if (live && event.type === "agent.tool" && event.payload["memory"])
        void cache.invalidateQueries({ queryKey: ["memories"] });
      if (live && event.type === "agent.tool" && event.payload["skillDraft"])
        void cache.invalidateQueries({ queryKey: ["skill-drafts", taskId] });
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
