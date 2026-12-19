// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  chatGroups,
  chatState,
  lastActivity,
  NO_REPOSITORY,
  readSidebarPrefs,
  saveSidebarPrefs,
  shortAge,
  sidebarKey,
} from "../src/lib/sidebar";
import { taskDetail } from "./task-detail";

afterEach(() => localStorage.clear());

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;

it("groups chats by repository, with the repository and the chat last worked in first", () => {
  const groups = chatGroups([
    taskDetail({ id: "docs-old", repoSlug: "team/docs", createdAt: at(1), updatedAt: at(2) }),
    taskDetail({ id: "ledger", repoSlug: "team/ledger", createdAt: at(3), updatedAt: at(3) }),
    taskDetail({ id: "private", createdAt: at(4), updatedAt: at(4) }),
    // A follow-up brings an old chat back to the top, and its repository with it.
    taskDetail({ id: "docs-new", repoSlug: "team/docs", createdAt: at(1), updatedAt: at(9) }),
  ]);
  expect(groups.map((group) => [group.key, group.tasks.map((task) => task.id)])).toEqual([
    ["team/docs", ["docs-new", "docs-old"]],
    [NO_REPOSITORY, ["private"]],
    ["team/ledger", ["ledger"]],
  ]);
});

it("lists a chat once, as it was last told, when it arrives twice", () => {
  const stale = taskDetail({ id: "same", title: "Before", status: "running", updatedAt: at(2) });
  const fresh = { ...stale, title: "After", status: "completed" as const, updatedAt: at(3) };
  for (const order of [
    [stale, fresh],
    [fresh, stale],
  ])
    expect(chatGroups(order)).toEqual([{ key: NO_REPOSITORY, tasks: [fresh] }]);
  expect(chatGroups([])).toEqual([]);
});

it("takes the later of when a chat was made and when it last changed", () => {
  expect(lastActivity({ createdAt: at(2), updatedAt: at(5) })).toBe(at(5));
  expect(lastActivity({ createdAt: at(5), updatedAt: at(2) })).toBe(at(5));
});

it("says what each chat needs, and counts a result as news until it is opened", () => {
  const seen = { since: at(1), seen: { read: at(5) } };
  const state = (overrides: Parameters<typeof taskDetail>[0], open = false) =>
    chatState(taskDetail({ finishedAt: null, ...overrides }), seen, open);

  expect(state({ status: "awaiting_input" })).toBe("needs-you");
  expect(state({ status: "completed", unansweredQuestions: "Which one?" })).toBe("needs-you");
  expect(state({ status: "awaiting_input", mine: false })).toBe("waiting");
  expect(state({ status: "running" })).toBe("working");
  expect(state({ status: "queued" })).toBe("queued");
  expect(state({ status: "cancelled", finishedAt: at(5) })).toBe("cancelled");

  expect(state({ status: "completed", finishedAt: at(5) })).toBe("new-result");
  expect(state({ status: "failed", finishedAt: at(5) })).toBe("new-failure");
  // The chat on screen is being read, and one read before stays read.
  expect(state({ status: "completed", finishedAt: at(5) }, true)).toBe("done");
  expect(state({ status: "failed", finishedAt: at(5) }, true)).toBe("failed");
  expect(state({ id: "read", status: "completed", finishedAt: at(5) })).toBe("done");
  // Someone else's result, and one from before the first visit, are not news.
  expect(state({ status: "completed", finishedAt: at(5), mine: false })).toBe("done");
  expect(
    chatState(
      taskDetail({ status: "failed", finishedAt: at(5) }),
      {
        since: at(9),
        seen: {},
      },
      false,
    ),
  ).toBe("failed");
});

it("gives a chat's age in a few characters", () => {
  const now = Date.parse(at(20));
  const ago = (seconds: number) => shortAge(new Date(now - seconds * 1000).toISOString(), now);
  expect(ago(0)).toBe("now");
  expect(ago(59)).toBe("now");
  expect(ago(60)).toBe("1m");
  expect(ago(59 * 60)).toBe("59m");
  expect(ago(3 * 3600)).toBe("3h");
  expect(ago(2 * 86_400)).toBe("2d");
  expect(ago(13 * 86_400)).toBe("13d");
  expect(ago(28 * 86_400)).toBe("4w");
  // A clock that runs behind the server never shows a chat from the future.
  expect(ago(-90)).toBe("now");
  expect(shortAge("not a date", now)).toBe("");
});

it("remembers the sidebar per person and deployment, and survives anything else in storage", () => {
  const key = sidebarKey("https://boxes.example", "me");
  expect(key).not.toBe(sidebarKey("https://boxes.example", "you"));
  expect(key).not.toBe(sidebarKey("https://other.example", "me"));
  expect(readSidebarPrefs(key)).toEqual({ collapsed: false, folded: [] });

  saveSidebarPrefs(key, { collapsed: true, folded: ["team/docs"] });
  expect(readSidebarPrefs(key)).toEqual({ collapsed: true, folded: ["team/docs"] });
  expect(readSidebarPrefs(sidebarKey("https://boxes.example", "you")).collapsed).toBe(false);

  localStorage.setItem(key, JSON.stringify({ collapsed: "yes", folded: ["a", 7, null] }));
  expect(readSidebarPrefs(key)).toEqual({ collapsed: false, folded: ["a"] });
  localStorage.setItem(key, JSON.stringify({ folded: "all" }));
  expect(readSidebarPrefs(key)).toEqual({ collapsed: false, folded: [] });
  for (const broken of ["{", "7", "null"]) {
    localStorage.setItem(key, broken);
    expect(readSidebarPrefs(key)).toEqual({ collapsed: false, folded: [] });
  }
});
