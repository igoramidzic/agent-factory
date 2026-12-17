import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ChangeCounts } from "@/lib/activity";
import { useSession } from "@/lib/session";

/** The diff is read only while it is `wanted`, and again whenever the task saves a new one. */
export function useTaskChanges(taskId: string, wanted: boolean, saved: ChangeCounts | undefined) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (saved) void queryClient.invalidateQueries({ queryKey: ["task-changes", taskId] });
  }, [queryClient, taskId, saved]);
  return useQuery({
    queryKey: ["task-changes", taskId],
    queryFn: () => client.taskChanges(taskId),
    enabled: wanted,
    staleTime: Infinity,
  });
}

export type PanelState = "closed" | "open" | "full";

const storageKey = (taskId: string) => `agent-factory.changes-panel:${taskId}`;

function remembered(taskId: string): PanelState | undefined {
  try {
    const saved = sessionStorage.getItem(storageKey(taskId));
    return saved === "open" || saved === "full" || saved === "closed" ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Below this there is no room beside the conversation, so the panel covers it. */
const SIDE_BY_SIDE = "(min-width: 64rem)";

function watchWidth(onChange: () => void) {
  const media = window.matchMedia(SIDE_BY_SIDE);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Whether an open panel leaves the conversation in view. */
export function useSideBySide(): boolean {
  return useSyncExternalStore(
    watchWidth,
    () => window.matchMedia(SIDE_BY_SIDE).matches,
    () => true,
  );
}

/**
 * The panel comes in by itself when a running task starts to change files, where
 * there is room for it. Once someone has opened or closed it, it is theirs: it
 * stays that way for this task until the tab is closed.
 */
export function useChangesPanel(taskId: string, writing: boolean) {
  const [chosen, setChosen] = useState(() => remembered(taskId));
  const [arrived, setArrived] = useState(false);
  if (writing && !arrived && window.matchMedia(SIDE_BY_SIDE).matches) setArrived(true);

  const setPanel = useCallback(
    (next: PanelState) => {
      setChosen(next);
      try {
        sessionStorage.setItem(storageKey(taskId), next);
      } catch {
        // It is still remembered until the page is left.
      }
    },
    [taskId],
  );
  return [chosen ?? (arrived ? "open" : "closed"), setPanel] as const;
}
