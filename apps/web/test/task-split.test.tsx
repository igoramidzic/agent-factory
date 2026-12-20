// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "./dom";
import { TaskSplit } from "../src/components/task-split";
import type { PanelState } from "../src/hooks/use-changes";

const WIDTH_KEY = "agent-factory.panel-width";

/** jsdom lays nothing out: the split is 1200 wide and its panel 500. */
function layout(wide: boolean) {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: wide,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.state ? 500 : 1200;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1200, 800),
  );
}

function split(state: PanelState, width?: string) {
  const view = render(
    <TaskSplit state={state} panel={<aside aria-label="Changes">diff</aside>} width={width}>
      <p>conversation</p>
    </TaskSplit>,
  );
  const root = view.container.firstElementChild as HTMLElement;
  return { ...view, root, panelWidth: () => root.style.getPropertyValue("--panel-width") };
}

beforeEach(() => layout(true));

it("opens the panel beside the page and leaves the page in reach", () => {
  const { panelWidth, rerender } = split("closed", "30rem");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(document.documentElement.dataset.sidePanel).toBeUndefined();

  rerender(
    <TaskSplit state="open" panel={<aside aria-label="Changes">diff</aside>} width="30rem">
      <p>conversation</p>
    </TaskSplit>,
  );
  screen.getByRole("complementary", { name: "Changes" });
  screen.getByRole("separator", { name: "Resize panel" });
  expect(panelWidth()).toBe("30rem");
  expect(screen.getByText("conversation").closest("[inert]")).toBeNull();
  // Whatever floats over the corner of the page makes way while it is open.
  expect(document.documentElement.dataset.sidePanel).toBe("");
});

it("covers the page when it fills the room or the window is narrow", () => {
  const full = split("full");
  expect(screen.getByText("conversation").closest("[inert]")).not.toBeNull();
  expect(screen.queryByRole("separator")).toBeNull();
  full.unmount();
  expect(document.documentElement.dataset.sidePanel).toBeUndefined();

  layout(false);
  split("open");
  screen.getByRole("complementary", { name: "Changes" });
  expect(screen.getByText("conversation").closest("[inert]")).not.toBeNull();
  expect(screen.queryByRole("separator")).toBeNull();
});

it("keeps the panel until it has slid out", () => {
  vi.useFakeTimers();
  try {
    const { rerender } = split("open");
    rerender(
      <TaskSplit state="closed" panel={<aside aria-label="Changes">diff</aside>}>
        <p>conversation</p>
      </TaskSplit>,
    );
    const panel = screen.getByText("diff");
    expect(panel.closest("[inert]")?.getAttribute("data-state")).toBe("closed");
    act(() => void vi.advanceTimersByTime(350));
    expect(screen.queryByText("diff")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("resizes from the keyboard, remembers the width and forgets it on a double click", () => {
  const first = split("open");
  const handle = screen.getByRole("separator", { name: "Resize panel" });
  expect(first.panelWidth()).toContain("clamp(");

  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(first.panelWidth()).toBe("min(532px, 100cqw - 352px)");
  expect(localStorage.getItem(WIDTH_KEY)).toBe("532");
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(localStorage.getItem(WIDTH_KEY)).toBe("468");
  // Any other key is left alone.
  fireEvent.keyDown(handle, { key: "ArrowUp" });
  expect(localStorage.getItem(WIDTH_KEY)).toBe("468");

  first.unmount();
  const again = split("open");
  expect(again.panelWidth()).toBe("min(468px, 100cqw - 352px)");
  fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize panel" }));
  expect(again.panelWidth()).toContain("clamp(");
  expect(localStorage.getItem(WIDTH_KEY)).toBeNull();
});

it("drags to a new width without squeezing either side away", () => {
  const { panelWidth, root } = split("open");
  const handle = screen.getByRole("separator", { name: "Resize panel" });
  // Moving over it without pressing does nothing.
  fireEvent.pointerMove(handle, { clientX: 500 });
  expect(localStorage.getItem(WIDTH_KEY)).toBeNull();

  fireEvent.pointerDown(handle, { pointerId: 1, clientX: 700 });
  expect(root.className).toContain("select-none");
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
  expect(panelWidth()).toBe("min(600px, 100cqw - 352px)");
  // Neither the page nor the panel gets narrower than it can be read at.
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 40 });
  expect(localStorage.getItem(WIDTH_KEY)).toBe("848");
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 1190 });
  expect(localStorage.getItem(WIDTH_KEY)).toBe("352");
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(root.className).not.toContain("select-none");
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
  expect(localStorage.getItem(WIDTH_KEY)).toBe("352");
});

it("ignores a remembered width that could not be a width", () => {
  for (const saved of ["wide", "12", "-400"]) {
    localStorage.setItem(WIDTH_KEY, saved);
    const view = split("open");
    expect(view.panelWidth()).toContain("clamp(");
    view.unmount();
  }
});
