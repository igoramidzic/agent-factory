// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import "./dom";
import { dismiss, useDismissed } from "../src/lib/dismissed";

const key = "agent-factory.dismissed::me";
const dismissed = (user = "me") => [...renderHook(() => useDismissed(user)).result.current];

it("keeps what each person dismissed, the newest first, without growing without end", () => {
  for (let i = 0; i < 501; i++) dismiss("me", "answer-" + i);
  dismiss("me", "answer-400");
  expect(dismissed()).toHaveLength(500);
  expect(dismissed().slice(0, 2)).toEqual(["answer-400", "answer-500"]);
  expect(dismissed()).not.toContain("answer-0");
  expect(dismissed("you")).toEqual([]);
});

it("hears of a suggestion dismissed in another tab", () => {
  const { result } = renderHook(() => useDismissed("me"));
  act(() => {
    localStorage.setItem(key, '["answer-1"]');
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect([...result.current]).toEqual(["answer-1"]);
});

it.each(["{broken", "{}", "[1]"])("starts over when storage holds %s", (saved) => {
  localStorage.setItem(key, saved);
  expect(dismissed()).toEqual([]);
  dismiss("me", "answer-1");
  expect(dismissed()).toEqual(["answer-1"]);
});
