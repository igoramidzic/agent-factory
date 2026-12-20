import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ChangeCounts } from "@/lib/activity";
import { useSession } from "@/lib/session";

/** The diff is read only while it is `wanted`, and again whenever the task saves a new one. */
export function useTaskChanges(
  taskId: string,
  wanted: boolean,
  saved: ChangeCounts | undefined,
  revision?: number,
) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (saved || revision)
      void queryClient.invalidateQueries({ queryKey: ["task-changes", taskId] });
  }, [queryClient, taskId, saved, revision]);
  return useQuery({
    queryKey: ["task-changes", taskId],
    queryFn: () => client.taskChanges(taskId),
    enabled: wanted,
    staleTime: revision ? 0 : Infinity,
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

const tabKey = (taskId: string) => `agent-factory.panel-tab:${taskId}`;

/** The tab a task's panel shows, for this visit. Without one it lists what it can show. */
export function usePanelTab<Tab extends string>(taskId: string, known: readonly Tab[]) {
  const [tab, setChosen] = useState<Tab | null>(() => {
    try {
      const saved = sessionStorage.getItem(tabKey(taskId)) as Tab | null;
      return saved && known.includes(saved) ? saved : null;
    } catch {
      return null;
    }
  });
  const setTab = useCallback(
    (next: Tab | null) => {
      setChosen(next);
      try {
        if (next) sessionStorage.setItem(tabKey(taskId), next);
        else sessionStorage.removeItem(tabKey(taskId));
      } catch {
        // It is still remembered until the page is left.
      }
    },
    [taskId],
  );
  return [tab, setTab] as const;
}

/** Below this the sidebar leaves no room beside the conversation, so the panel covers it. */
const SIDE_BY_SIDE = "(min-width: 72rem)";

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

/** Remember manual choices for this task in the current tab. */
export function useChangesPanel(taskId: string) {
  const [chosen, setChosen] = useState<PanelState>(() => remembered(taskId) ?? "closed");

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
  return [chosen, setPanel] as const;
}
