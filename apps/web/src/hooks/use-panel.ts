import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { track } from "@/lib/analytics";

/** The panel beside a chat: put away, next to the conversation, or over all of it. */
export type PanelState = "closed" | "open" | "full";

const stateKey = (taskId: string) => `agent-factory.changes-panel:${taskId}`;

function rememberedState(taskId: string): PanelState {
  try {
    const saved = sessionStorage.getItem(stateKey(taskId));
    return saved === "open" || saved === "full" ? saved : "closed";
  } catch {
    return "closed";
  }
}

/** How a chat's panel was left, for this visit. */
export function usePanelState(taskId: string) {
  const [state, setState] = useState(() => rememberedState(taskId));
  const update = useCallback(
    (change: (now: PanelState) => PanelState) =>
      setState((now) => {
        const next = change(now);
        try {
          sessionStorage.setItem(stateKey(taskId), next);
        } catch {
          // It is still remembered until the page is left.
        }
        return next;
      }),
    [taskId],
  );
  return [state, update] as const;
}

/** The first time this visit that a chat's plan can be shown by itself. It then stays put away. */
export function showsPlan(taskId: string, seq: number): boolean {
  const key = `agent-factory.plan-shown:${taskId}`;
  try {
    if (sessionStorage.getItem(key) === String(seq)) return false;
    sessionStorage.setItem(key, String(seq));
  } catch {
    // Without storage it can only show again.
  }
  return true;
}

const tabKey = (taskId: string) => `agent-factory.panel-tabs:${taskId}`;

const TOOLS = [
  "changes",
  "plan",
  "side-chat",
  "requests",
  "sub-agents",
  "document",
  "skill",
] as const;
type Tool = (typeof TOOLS)[number];

/**
 * A tab in a chat's panel. Changes, plan, requests and sub-agents have one tab each. A side chat's tab
 * is that chat, a document's that document and a skill's that skill, so each has its own.
 * A tab with no tool yet is a new tab, which lists what it can become.
 */
export type PanelTab = { id: string; tool: Tool | null };
/** `closed` is the last tab, kept on screen while the panel slides away. */
type Tabs = { tabs: PanelTab[]; active: string | null; closed?: string };
const SINGLE: ReadonlySet<Tool> = new Set(["changes", "plan", "requests", "sub-agents"]);
const tabFor = (tool: Tool, id?: string): PanelTab => ({
  id: SINGLE.has(tool) ? tool : (id ?? crypto.randomUUID()),
  tool,
});
const isTab = (tab: unknown): tab is PanelTab => {
  const t = tab as PanelTab | null;
  return typeof t?.id === "string" && (t.tool === null || TOOLS.includes(t.tool));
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
 * The tabs a chat's panel holds, for this visit. With none, the panel shows a new tab.
 * Tools that are not `available` are left out. Closing the last tab leaves it in place
 * until the panel is `shown` again, so the panel never empties as it closes.
 */
export function usePanelTabs(
  taskId: string,
  available: (tool: Tool, id: string) => boolean,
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
  const kept = state.tabs.filter((tab) => tab.tool === null || available(tab.tool, tab.id));
  // With nothing open, the panel is a new tab of its own.
  const tabs = kept.length ? kept : [{ id: "new", tool: null }];
  const active = tabs.find((tab) => tab.id === state.active) ?? tabs.at(-1)!;
  const { id: activeId, tool: activeTool } = active;
  useEffect(() => {
    if (shown && activeTool) track("Panel Viewed", { chat_id: taskId, panel: activeTool });
  }, [shown, taskId, activeId, activeTool]);
  const show = useCallback(
    (tab: PanelTab, replacing?: string) => update((state) => placed(state, tab, replacing)),
    [update],
  );
  return {
    tabs,
    active,
    select: useCallback((id: string) => update((s) => ({ ...s, active: id })), [update]),
    /** Shows a tool, or the side chat, document or skill with this id. */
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
    /** Makes a new tab into one of these. */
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
      return true;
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
