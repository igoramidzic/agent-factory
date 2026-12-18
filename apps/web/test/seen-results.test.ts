import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isNewResult, markSeen, readSeenResults } from "../src/lib/seen-results";

vi.mock("../src/lib/session", () => ({ API_BASE_URL: "" }));

const done = (id: string, finishedAt: string | null, status = "completed" as const) =>
  ({ id, finishedAt, status, mine: true }) as const;

let saved: Record<string, string>;
beforeEach(() => {
  saved = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved[key] ?? null,
    setItem: (key: string, value: string) => {
      saved[key] = value;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

it("counts only what finished after the first visit, until it is looked at", () => {
  const first = readSeenResults("me", new Date("2026-12-10T00:00:00Z"));
  // Nobody starts with every old task as news.
  expect(isNewResult(done("old", "2026-12-09T00:00:00.000Z"), first)).toBe(false);
  const fresh = done("fresh", "2026-12-11T00:00:00.000Z");
  expect(isNewResult(fresh, first)).toBe(true);
  expect(isNewResult({ ...fresh, status: "failed" }, first)).toBe(true);
  // The person's own cancelling, someone else's task and a task still going are not news.
  expect(isNewResult({ ...fresh, status: "cancelled" }, first)).toBe(false);
  expect(isNewResult({ ...fresh, mine: false }, first)).toBe(false);
  expect(isNewResult(done("going", null), first)).toBe(false);

  const seen = markSeen("me", [fresh, done("going", null)]);
  expect(isNewResult(fresh, seen)).toBe(false);
  expect(readSeenResults("me")).toEqual(seen);
  expect(seen.since).toBe(first.since);
  // A follow-up finishes the task again, and that is a new result.
  expect(isNewResult({ ...fresh, finishedAt: "2026-12-12T00:00:00.000Z" }, seen)).toBe(true);
  // Another account on this browser has looked at nothing.
  expect(isNewResult(fresh, readSeenResults("you", new Date("2026-12-10T00:00:00Z")))).toBe(true);
});

it("starts over quietly when storage is blocked or holds something else", () => {
  saved["agent-factory.seen-results::me"] = "{broken";
  expect(readSeenResults("me", new Date("2026-12-10T00:00:00Z")).seen).toEqual({});
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  });
  const blocked = markSeen("me", [done("a", "2026-12-11T00:00:00.000Z")]);
  expect(blocked.seen).toEqual({ a: "2026-12-11T00:00:00.000Z" });
});

it("forgets the oldest finishes instead of growing without end", () => {
  const many = Array.from({ length: 520 }, (_, i) =>
    done(`t${i}`, new Date(Date.UTC(2027, 0, 1) + i * 1000).toISOString()),
  );
  const { seen } = markSeen("me", many);
  expect(Object.keys(seen)).toHaveLength(500);
  expect(seen["t519"]).toBeDefined();
  expect(seen["t0"]).toBeUndefined();
});
