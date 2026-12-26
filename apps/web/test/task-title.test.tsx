// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { TaskTitle, titleTransition } from "../src/components/task-title";
import "./dom";

afterEach(() => void vi.useRealTimers());

/** A title on screen. `typed` is what the animation shows in its place, if it is running. */
function shown(title: string) {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  const view = render(<TaskTitle title={title} className="truncate" />);
  return {
    rename: (next: string) => view.rerender(<TaskTitle title={next} className="truncate" />),
    wait: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
    typed: () => view.container.querySelector("[aria-hidden=true]")?.textContent ?? null,
    read: () =>
      [...view.container.querySelectorAll("span > span:not([aria-hidden])")].map(
        (part) => part.textContent,
      ),
  };
}

it("shows the full title on mount without a cursor or a replay", () => {
  const html = renderToStaticMarkup(<TaskTitle title="Fix retries" className="truncate" />);
  expect(html).toContain("Fix retries");
  expect(html).not.toContain("aria-hidden");
});

it("erases, pauses, then types whole graphemes and finishes even for long names", () => {
  const frame = titleTransition("👩‍💻abc", "é👍🏽xy");
  expect(frame(0)).toBe("👩‍💻abc");
  expect(frame(36)).toBe("👩‍💻");
  expect(frame(75)).toBe("");
  expect(frame(190)).toBe("é👍🏽");
  expect(frame(240)).toBeNull();
  expect(titleTransition("a".repeat(120), "b".repeat(120))(1210)).toBeNull();
});

it("types a new title over the old one, which assistive technology reads at once", () => {
  const { rename, wait, typed, read } = shown("Old name");
  rename("Fix retries");
  expect(read()).toEqual(["Fix retries"]);
  expect(typed()).toBe("Old name");
  wait(48);
  expect("Old name".startsWith(typed()!)).toBe(true);
  expect(typed()!.length).toBeLessThan(8);
  wait(300);
  expect("Fix retries".startsWith(typed()!)).toBe(true);
  expect(typed()!.length).toBeGreaterThan(0);
  wait(1000);
  expect(typed()).toBeNull();
});

it("carries on from what is on screen when the title changes again mid-way", () => {
  const { rename, wait, typed } = shown("Old name");
  rename("Fix retries");
  wait(320);
  const partial = typed()!;
  rename("Ship it");
  expect(typed()).toBe(partial);
  wait(16);
  expect(partial.startsWith(typed()!)).toBe(true);
});

it.each(["reduced motion", "a hidden tab"])("swaps the title with no animation for %s", (why) => {
  if (why === "a hidden tab") vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  else vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: true }));
  const { rename, typed, read } = shown("Old name");
  rename("Fix retries");
  expect(typed()).toBeNull();
  expect(read()).toEqual(["Fix retries"]);
});
