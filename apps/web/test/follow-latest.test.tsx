// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import "./dom";
import { useFollowLatest } from "../src/components/task-view";

/** A conversation taller than its box. jsdom lays nothing out, so the heights are given. */
function Conversation({
  count,
  live,
  session,
  preview,
}: {
  count: number;
  live: boolean;
  session?: string;
  preview?: boolean;
}) {
  const { history, showLatest, jumpToLatest, followIfPinned } = useFollowLatest(
    count,
    live,
    false,
    session,
  );
  return (
    <>
      <div
        data-testid="history"
        ref={(element) => {
          if (element) {
            Object.defineProperty(element, "clientHeight", { configurable: true, value: 200 });
            Object.defineProperty(element, "scrollHeight", {
              configurable: true,
              get: () => 200 + count * 100,
            });
          }
          history(element);
        }}
      />
      {preview && (
        <div
          ref={(el) => {
            if (el) followIfPinned();
          }}
        />
      )}
      {showLatest && (
        <button type="button" onClick={jumpToLatest}>
          Jump to latest
        </button>
      )}
    </>
  );
}

const history = () => screen.getByTestId("history");
function scrollTo(top: number) {
  history().scrollTop = top;
  fireEvent.scroll(history());
}

it("opens a chat on its newest entry and follows new ones while the reader stays there", () => {
  const view = render(<Conversation count={0} live />);
  // The conversation arrives: it is read from where it has got to.
  view.rerender(<Conversation count={8} live />);
  expect(history().scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

  view.rerender(<Conversation count={9} live />);
  expect(history().scrollTop).toBe(1100);
  // Within a few pixels of the end still counts as being there.
  scrollTo(870);
  view.rerender(<Conversation count={10} live />);
  expect(history().scrollTop).toBe(1200);
});

it("leaves a reader who scrolled back alone until they ask for the latest", async () => {
  const user = userEvent.setup();
  const view = render(<Conversation count={8} live />);
  act(() => scrollTo(300));
  const jump = screen.getByRole("button", { name: "Jump to latest" });
  view.rerender(<Conversation count={12} live />);
  expect(history().scrollTop).toBe(300);

  await user.click(jump);
  expect(history().scrollTop).toBe(1400);
  act(() => scrollTo(1400));
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  view.rerender(<Conversation count={13} live />);
  expect(history().scrollTop).toBe(1500);
});

it("shows the end of the work once more as it finishes, then stays where it is put", () => {
  const view = render(<Conversation count={8} live />);
  // The outcome arrives as the task stops being live.
  view.rerender(<Conversation count={9} live={false} />);
  expect(history().scrollTop).toBe(1100);
  view.rerender(<Conversation count={10} live={false} />);
  expect(history().scrollTop).toBe(1100);
});

it("returns to the reading position only for the same chat after replay", () => {
  const view = render(<Conversation key="one" session="one" count={8} live />);
  act(() => scrollTo(300));
  view.rerender(<Conversation key="two" session="two" count={8} live />);
  expect(history().scrollTop).toBe(1000);
  view.rerender(<Conversation key="one" session="one" count={0} live />);
  view.rerender(<Conversation key="one" session="one" count={12} live />);
  expect(history().scrollTop).toBe(300);
  expect(screen.getByRole("button", { name: "Jump to latest" })).toBeDefined();
});

it("keeps the bottom visible through queue expansion only when already following", () => {
  let resize!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  render(<Conversation count={8} live />);
  function shrink(height: number) {
    Object.defineProperty(history(), "clientHeight", { configurable: true, value: height });
    act(() => resize());
  }
  act(() => scrollTo(800));
  shrink(175);
  expect(history().scrollTop).toBe(1000);
  act(() => scrollTo(825));
  shrink(120);
  expect(history().scrollTop).toBe(1000);
  act(() => scrollTo(300));
  shrink(95);
  expect(history().scrollTop).toBe(300);
});

it("follows late plugin previews only while the reader is at the end", () => {
  const view = render(<Conversation count={8} live={false} />);
  act(() => scrollTo(800));
  view.rerender(<Conversation count={9} live={false} preview />);
  expect(history().scrollTop).toBe(1100);
  act(() => scrollTo(300));
  view.rerender(<Conversation count={10} live={false} preview />);
  expect(history().scrollTop).toBe(300);
});
