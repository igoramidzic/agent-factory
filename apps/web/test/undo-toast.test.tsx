// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { Toaster } from "../src/components/ui/sonner";
import { undoToast } from "../src/lib/undo-toast";
import "./dom";

afterEach(() => {
  vi.useRealTimers();
  toast.dismiss();
});

const toasts = () => [...document.querySelectorAll("[data-sonner-toast]")];

function show(undo: () => Promise<unknown>) {
  render(<Toaster />);
  act(() => {
    undoToast("Chat archived", { undo, undoing: "Restoring chat…", undone: "Chat restored" });
  });
}

it("undoes in the same toast, from start to finish", async () => {
  const user = userEvent.setup();
  let finish = () => {};
  const undo = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  show(undo);
  await screen.findByText("Chat archived");
  const [shown] = toasts();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Restoring chat…");
  expect(undo).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(toasts()).toEqual([shown]);

  finish();
  await screen.findByText("Chat restored");
  expect(toasts()).toEqual([shown]);
  expect(shown?.getAttribute("data-removed")).toBe("false");
});

it("goes straight to the result when undoing is quick, and undoes only once", async () => {
  const user = userEvent.setup();
  const loading = vi.spyOn(toast, "loading");
  const undo = vi.fn(async () => {});
  show(undo);
  await user.dblClick(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Chat restored");
  expect(loading).not.toHaveBeenCalled();
  expect(undo).toHaveBeenCalledOnce();
});

it("says in the same toast why undoing failed", async () => {
  const user = userEvent.setup();
  show(() => Promise.reject(new Error("The server is away")));
  await screen.findByText("Chat archived");
  const [shown] = toasts();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("The server is away");
  expect(toasts()).toEqual([shown]);
});

it("stays while undoing, then gives the result its full time and closes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let finish = () => {};
  show(() => new Promise<void>((resolve) => (finish = resolve)));
  await screen.findByText("Chat archived");
  // Most of the first message's time is gone before Undo is pressed.
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await user.unhover(toasts()[0]!);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(screen.getByText("Restoring chat…")).toBeDefined();

  finish();
  await screen.findByText("Chat restored");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(toasts()[0]?.getAttribute("data-removed")).toBe("false");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await waitFor(() => expect(toasts()).toEqual([]));
});
