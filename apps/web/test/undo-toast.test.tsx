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

const archived = (undo: () => Promise<unknown>) =>
  undoToast({ did: "Archived", noun: ["chat", "chats"], undo });

function show(undo: () => Promise<unknown>) {
  render(<Toaster />);
  act(() => {
    archived(undo);
  });
}

it("undoes in the same toast, from start to finish", async () => {
  const user = userEvent.setup();
  let finish = () => {};
  const undo = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  show(undo);
  await screen.findByText("Archived chat");
  const [shown] = toasts();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Restoring chat…");
  expect(undo).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(toasts()).toEqual([shown]);

  finish();
  await screen.findByText("Restored chat");
  expect(toasts()).toEqual([shown]);
  expect(shown?.getAttribute("data-removed")).toBe("false");
});

it("goes straight to the result when undoing is quick, and undoes only once", async () => {
  const user = userEvent.setup();
  const loading = vi.spyOn(toast, "loading");
  const undo = vi.fn(async () => {});
  show(undo);
  await user.dblClick(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Restored chat");
  expect(loading).not.toHaveBeenCalled();
  expect(undo).toHaveBeenCalledOnce();
});

it("says in the same toast why undoing failed", async () => {
  const user = userEvent.setup();
  show(() => Promise.reject(new Error("The server is away")));
  await screen.findByText("Archived chat");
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
  await screen.findByText("Archived chat");
  // Most of the first message's time is gone before Undo is pressed.
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await user.unhover(toasts()[0]!);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(screen.getByText("Restoring chat…")).toBeDefined();

  finish();
  await screen.findByText("Restored chat");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(toasts()[0]?.getAttribute("data-removed")).toBe("false");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await waitFor(() => expect(toasts()).toEqual([]));
});

it("counts up in one toast, with its full time again, and undoes all of it, latest first", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const undone: number[] = [];
  const undo = (n: number) => async () => void undone.push(n);
  show(undo(1));
  await screen.findByText("Archived chat");
  const [shown] = toasts();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  act(() => archived(undo(2)));
  act(() => archived(undo(3)));
  await screen.findByText("Archived 3 chats");
  expect(toasts()).toEqual([shown]);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(shown?.getAttribute("data-removed")).toBe("false");

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Restored 3 chats");
  expect(undone).toEqual([3, 2, 1]);
  expect(toasts()).toEqual([shown]);
});

it("undoes the rest when one cannot be undone, and says why", async () => {
  const user = userEvent.setup();
  const first = vi.fn(async () => {});
  show(first);
  act(() => archived(() => Promise.reject(new Error("The server is away"))));
  await screen.findByText("Archived 2 chats");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("The server is away");
  expect(first).toHaveBeenCalledOnce();
});

it("starts counting again once the toast is closed, and ⌘Z no longer undoes it", async () => {
  const user = userEvent.setup();
  const first = vi.fn(async () => {});
  show(first);
  await user.click(await screen.findByRole("button", { name: "Close toast" }));
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(toasts()).toEqual([]));
  act(() => archived(async () => {}));
  await screen.findByText("Archived chat");
  expect(first).not.toHaveBeenCalled();
});

it.each(["Meta", "Control"])(
  "undoes the latest thing done with %s+Z, one toast at a time",
  async (key) => {
    const user = userEvent.setup();
    const chat = vi.fn(async () => {});
    const skill = vi.fn(async () => {});
    show(chat);
    act(() => undoToast({ did: "Deleted", noun: ["skill", "skills"], undo: skill }));
    await screen.findByText("Deleted skill");
    expect(toasts()).toHaveLength(2);
    await user.keyboard(`{${key}>}{Shift>}z{/Shift}{/${key}}`);
    expect(skill).not.toHaveBeenCalled();
    await user.keyboard(`{${key}>}z{/${key}}`);
    expect(skill).toHaveBeenCalledOnce();
    expect(chat).not.toHaveBeenCalled();
    await user.keyboard(`{${key}>}z{/${key}}`);
    await waitFor(() => expect(chat).toHaveBeenCalledOnce());
    await user.keyboard(`{${key}>}z{/${key}}`);
    expect(skill).toHaveBeenCalledOnce();
    expect(chat).toHaveBeenCalledOnce();
  },
);

it("leaves ⌘Z to a field that was typed in since", async () => {
  const user = userEvent.setup();
  render(<input aria-label="Message" />);
  const undo = vi.fn(async () => {});
  await user.type(screen.getByRole("textbox"), "Before");
  show(undo);
  await screen.findByText("Archived chat");
  await user.keyboard(" and after");
  await user.keyboard("{Meta>}z{/Meta}");
  expect(undo).not.toHaveBeenCalled();
  // Archiving another is the latest thing done again, though the field still has the focus.
  act(() => archived(undo));
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
});
