import type { ChatRepository, TaskChanges } from "@af/core/api-contract";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChangeCounts } from "@/lib/activity";
import { useSession } from "@/lib/session";

/** Without a repository, the changes are those of the one the chat works in. */
export const taskChangesKey = (taskId: string, repository?: ChatRepository) => [
  "task-changes",
  taskId,
  ...(repository ? [repository.tla, repository.repo] : []),
];

/** Under the same key, so whatever has the changes read again does so for their summary. */
const summaryKey = (taskId: string, repository?: ChatRepository) => [
  ...taskChangesKey(taskId),
  "summary",
  ...(repository ? [repository.tla, repository.repo] : []),
];

type Read = { data: TaskChanges | undefined; dataUpdatedAt: number; error: Error | null };
export type Changes = {
  /** The newest that is known, which for a chat may be without its diffs. */
  latest: TaskChanges | undefined;
  /** With the diffs, once they were asked for. */
  full: { data: TaskChanges | undefined; error: Error | null };
};
const changesOf = (full: Read, summary: Read): Changes => ({
  latest: summary.data && summary.dataUpdatedAt > full.dataUpdatedAt ? summary.data : full.data,
  full: { data: full.data, error: full.error },
});

/** The summary is on its way, and nothing is known yet. A chat does not wait for a second try. */
const awaited = (full: Read, summary: { isLoading: boolean; failureCount: number }) =>
  summary.isLoading && !summary.failureCount && !full.data;

/**
 * What the task changed, read again whenever it saves a new version. A chat has a summary,
 * which is there at once. Its diffs also ask the code host, so they wait for someone to look.
 */
export function useTaskChanges(
  taskId: string,
  wanted: { full: boolean; summary: boolean },
  saved: ChangeCounts | undefined,
  revision?: number,
  /** Where the chat works. Its changes are read again once that is another repository. */
  working?: string | null,
) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (saved || revision) void queryClient.invalidateQueries({ queryKey: taskChangesKey(taskId) });
  }, [queryClient, taskId, saved, revision]);
  const place = useRef(working);
  useEffect(() => {
    if (place.current && working && place.current !== working)
      void queryClient.invalidateQueries({ queryKey: taskChangesKey(taskId) });
    place.current = working ?? place.current;
  }, [queryClient, taskId, working]);
  const staleTime = revision ? 0 : Infinity;
  const full = useQuery({
    queryKey: taskChangesKey(taskId),
    queryFn: () => client.taskChanges(taskId),
    enabled: wanted.full,
    staleTime,
  });
  const summary = useQuery({
    queryKey: summaryKey(taskId),
    queryFn: () => client.taskChangesSummary(taskId),
    enabled: wanted.summary,
    staleTime,
  });
  return {
    ...changesOf(full, summary),
    error: wanted.summary ? summary.error : full.error,
    opening: awaited(full, summary),
  };
}

export type OtherChanges = Changes & { repository: ChatRepository; opening: boolean };

/** What the chat changed in repositories other than the one it works in, each read on its own. */
export function useOtherChanges(
  taskId: string,
  working: TaskChanges | undefined,
  /** The diffs are being looked at. */
  viewing: boolean,
): readonly OtherChanges[] {
  const { client } = useSession();
  const repositories = (working?.repositories ?? [])
    .filter((r) => !r.working && r.files > 0)
    .map(({ tla, repo }) => ({ tla, repo }));
  return useQueries({
    queries: [
      ...repositories.map((repository) => ({
        queryKey: taskChangesKey(taskId, repository),
        queryFn: () => client.taskChanges(taskId, repository),
        enabled: viewing,
      })),
      ...repositories.map((repository) => ({
        queryKey: summaryKey(taskId, repository),
        queryFn: () => client.taskChangesSummary(taskId, repository),
      })),
    ],
    combine: (results) =>
      repositories.map((repository, i) => {
        const summary = results[repositories.length + i]!;
        return {
          repository,
          ...changesOf(results[i]!, summary),
          opening: awaited(results[i]!, summary),
        };
      }),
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

const tabKey = (taskId: string) => `agent-factory.panel-tabs:${taskId}`;

/**
 * A tab in a task's panel. A side chat's tab is that chat, a document's that document and a
 * skill's that skill, so each has its own.
 * A tab with no tool yet is a new tab, which lists what it can become.
 */
export type PanelTab = {
  id: string;
  tool: "changes" | "side-chat" | "requests" | "sub-agents" | "document" | "skill" | null;
};
/** `closed` is the last tab, kept on screen while the panel slides away. */
type Tabs = { tabs: PanelTab[]; active: string | null; closed?: string };
const CHANGES: PanelTab = { id: "changes", tool: "changes" };
const REQUESTS: PanelTab = { id: "requests", tool: "requests" };
const AGENTS: PanelTab = { id: "sub-agents", tool: "sub-agents" };
type Tool = NonNullable<PanelTab["tool"]>;
/** Changes, requests and sub-agents have one tab each. Every side chat, document and skill has its own. */
const tabFor = (tool: Tool, id?: string): PanelTab =>
  tool === "changes"
    ? CHANGES
    : tool === "requests"
      ? REQUESTS
      : tool === "sub-agents"
        ? AGENTS
        : { id: id ?? crypto.randomUUID(), tool };
const isTab = (tab: unknown): tab is PanelTab => {
  const t = tab as PanelTab | null;
  return (
    typeof t?.id === "string" &&
    (t.tool === null ||
      t.tool === "changes" ||
      t.tool === "side-chat" ||
      t.tool === "requests" ||
      t.tool === "sub-agents" ||
      t.tool === "document" ||
      t.tool === "skill")
  );
};

/** A skill's tab is found by its name, which could otherwise be that of another tab. */
const SKILL_TAB = "skill:";
export const skillTab = (name: string) => SKILL_TAB + name;
export const skillOfTab = (id: string) => id.slice(SKILL_TAB.length);

/** Shows a tab, opening it after the current one (or in place of `replacing`) if it is not open. */
function placed({ tabs, active }: Tabs, tab: PanelTab, replacing?: string): Tabs {
  const others = tabs.filter((t) => t.id !== replacing);
  if (others.some((t) => t.id === tab.id)) return { tabs: others, active: tab.id };
  const at = tabs.findIndex((t) => t.id === (replacing ?? active));
  const next = [...others];
  next.splice(at < 0 ? next.length : replacing ? at : at + 1, 0, tab);
  return { tabs: next, active: tab.id };
}

function rememberedTabs(taskId: string): Tabs {
  try {
    const saved = JSON.parse(sessionStorage.getItem(tabKey(taskId)) ?? "null") as Tabs | null;
    const tabs = Array.isArray(saved?.tabs) ? saved.tabs.filter(isTab) : [];
    const active = tabs.some((tab) => tab.id === saved?.active) ? saved!.active : null;
    return { tabs, active: active ?? tabs.at(-1)?.id ?? null };
  } catch {
    return { tabs: [], active: null };
  }
}

/** Drops the last tab that was closed. */
function settled(state: Tabs): Tabs {
  if (!state.closed) return state;
  return { tabs: state.tabs.filter((t) => t.id !== state.closed), active: null };
}

/**
 * The tabs a task's panel holds, for this visit. With none, the panel shows a new tab.
 * Tools that are not `available` are left out. Closing the last tab leaves it in place
 * until the panel is `shown` again, so the panel never empties as it closes.
 */
export function usePanelTabs(
  taskId: string,
  available: (tab: PanelTab) => boolean,
  shown: boolean,
) {
  const [stored, setState] = useState(() => rememberedTabs(taskId));
  const update = useCallback(
    (change: (state: Tabs) => Tabs) =>
      setState((current) => {
        const next = change(settled(current));
        const saved = settled(next);
        try {
          if (saved.tabs.length) sessionStorage.setItem(tabKey(taskId), JSON.stringify(saved));
          else sessionStorage.removeItem(tabKey(taskId));
        } catch {
          // They are still remembered until the page is left.
        }
        return next;
      }),
    [taskId],
  );
  const state = shown ? settled(stored) : stored;
  const reopened = shown && !!stored.closed;
  useEffect(() => {
    if (reopened) setState(settled);
  }, [reopened]);
  const kept = state.tabs.filter((tab) => tab.tool === null || available(tab));
  // With nothing open, the panel is a new tab of its own.
  const tabs = kept.length ? kept : [{ id: "new", tool: null }];
  const active = tabs.find((tab) => tab.id === state.active) ?? tabs.at(-1)!;
  const show = useCallback(
    (tab: PanelTab, replacing?: string) => update((state) => placed(state, tab, replacing)),
    [update],
  );
  return {
    tabs,
    active,
    select: useCallback((id: string) => update((s) => ({ ...s, active: id })), [update]),
    /** Opens the changes, the requests or the sub-agents, or a side chat, document or skill in its own tab. */
    open: useCallback((tool: Tool, id?: string) => show(tabFor(tool, id)), [show]),
    /** Opens a new tab, or shows the one already open. */
    add: useCallback(
      () =>
        update((state) => {
          const blank = state.tabs.find((t) => t.tool === null);
          return blank
            ? { ...state, active: blank.id }
            : placed(state, { id: crypto.randomUUID(), tool: null });
        }),
      [update],
    ),
    /** Makes a new tab into a tool, a side chat already started or a document. */
    pick: useCallback(
      (tabId: string, tool: Tool, id?: string) => show(tabFor(tool, id), tabId),
      [show],
    ),
    /** Closes a tab. Says whether any are left; the last stays on screen as the panel goes. */
    close: (id: string) => {
      const left = kept.filter((tab) => tab.id !== id);
      if (!left.length) {
        update((state) => ({ ...state, closed: id }));
        return false;
      }
      update(({ tabs, active }) => {
        const at = tabs.findIndex((t) => t.id === id);
        const rest = tabs.filter((t) => t.id !== id);
        return {
          tabs: rest,
          active: active === id ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : active,
        };
      });
      return left.length > 0;
    },
  };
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
