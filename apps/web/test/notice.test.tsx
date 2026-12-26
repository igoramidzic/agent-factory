// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it } from "vitest";
import { Toaster } from "../src/components/ui/sonner";
import { notice } from "../src/lib/notice";
import "./dom";

afterEach(() => void toast.dismiss());

const toasts = () => [...document.querySelectorAll("[data-sonner-toast]")];

it("updates the notice on screen when the same happens again", async () => {
  render(<Toaster />);
  act(() => notice.success("Link copied", "copy"));
  await screen.findByText("Link copied");
  const [shown] = toasts();
  act(() => notice.error("Could not copy message", "copy"));
  await screen.findByText("Could not copy message");
  expect(toasts()).toEqual([shown]);

  act(() => notice.failure(new Error("The server is away")));
  act(() => notice.failure(new Error("The server is away")));
  await screen.findByText("The server is away");
  expect(toasts()).toHaveLength(2);
});

it("shows it anew once the last one is gone", async () => {
  render(<Toaster />);
  act(() => notice.success("Link copied", "copy"));
  await screen.findByText("Link copied");
  act(() => void toast.dismiss());
  await waitFor(() => expect(toasts()).toEqual([]));
  act(() => notice.success("Link copied", "copy"));
  await screen.findByText("Link copied");
});
