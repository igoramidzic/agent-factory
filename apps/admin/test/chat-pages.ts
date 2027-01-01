/** Opens the pages of the chats' evaluator, for tests. */

import { screen, within } from "@testing-library/react";
import { chatSetup } from "./chat-answers";
import { open } from "./open";

export const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/chat-evaluations/runner": { state: "ready", atOnce: 4, said: [] },
    "/chat-evaluations/setup": chatSetup(),
    ...more,
  });
/** One of the pages of a test chat. */
export const turnTo = async (user: ReturnType<typeof open>["user"], name: string) => {
  const tabs = await screen.findByRole("navigation", { name: "What to see of this chat" });
  await user.click(within(tabs).getByRole("link", { name }));
};
export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const card = (group: string, name: string | RegExp) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole<HTMLInputElement>("radio", {
    name,
  });
