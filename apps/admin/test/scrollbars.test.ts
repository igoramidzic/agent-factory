// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SCROLLBAR_LINGER_MS, showScrollbarsWhileScrolling } from "../src/web/lib/scrollbars";

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  stop = showScrollbarsWhileScrolling();
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-scrolling");
  vi.useRealTimers();
});

test("an element shows its scrollbar while it scrolls and hides it once it is still", () => {
  const list = document.body.appendChild(document.createElement("div"));
  const other = document.body.appendChild(document.createElement("div"));

  list.dispatchEvent(new Event("scroll"));
  expect(list.hasAttribute("data-scrolling")).toBe(true);
  expect(other.hasAttribute("data-scrolling")).toBe(false);

  // Scrolling again keeps it.
  vi.advanceTimersByTime(SCROLLBAR_LINGER_MS - 100);
  list.dispatchEvent(new Event("scroll"));
  vi.advanceTimersByTime(SCROLLBAR_LINGER_MS - 100);
  expect(list.hasAttribute("data-scrolling")).toBe(true);

  vi.advanceTimersByTime(100);
  expect(list.hasAttribute("data-scrolling")).toBe(false);
});

test("the window's own scrolling marks the page", () => {
  document.dispatchEvent(new Event("scroll"));
  expect(document.documentElement.hasAttribute("data-scrolling")).toBe(true);
  vi.advanceTimersByTime(SCROLLBAR_LINGER_MS);
  expect(document.documentElement.hasAttribute("data-scrolling")).toBe(false);
});

test("nothing is marked once it stops watching", () => {
  stop();
  const list = document.body.appendChild(document.createElement("div"));
  list.dispatchEvent(new Event("scroll"));
  expect(list.hasAttribute("data-scrolling")).toBe(false);
});
