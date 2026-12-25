// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { ChatShare, SharedMessage } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SharedChatPage } from "../src/pages/shared-chat";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const at = "2026-12-25T12:00:00.000Z";
const token = "a".repeat(32);
const link = location.origin + "/s/" + token;
const messages: SharedMessage[] = [
  { seq: 1, at, role: "requester", text: "Why is checkout slow?", files: 2 },
  { seq: 5, at, role: "assistant", text: "The cart query has **no index**." },
];
const preview = { through: 5, title: "Slow checkout", messages };
const share = { token, sharedAt: at, outdated: false };

afterEach(() => vi.unstubAllGlobals());

function openChat(client: Partial<AgentFactoryClient>, task = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  const chat = taskDetail({ status: "completed", workflow: "conversation", ...task });
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${chat.id}`,
    client: {
      getTask: async () => chat,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      ...client,
    },
  });
  return userEvent.setup();
}

it("turns a link on for exactly what was previewed, copies it and turns it off", async () => {
  const shareChat = vi.fn(async (): Promise<ChatShare> => ({ share, preview }));
  const stopSharingChat = vi.fn(async (): Promise<ChatShare> => ({ share: null, preview }));
  const user = openChat({
    chatShare: async () => ({ share: null, preview }),
    shareChat,
    stopSharingChat,
  });
  await user.click(await screen.findByRole("button", { name: "Share" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Share chat" }));
  const toggle = await dialog.findByRole("switch", {
    name: "Anyone signed in with the link can view",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(dialog.queryByRole("textbox")).toBeNull();
  const shown = within(dialog.getByRole("group", { name: "Shared messages" }));
  shown.getByText("Why is checkout slow?");
  shown.getByText("2 files not shared");
  expect(shown.getByText("no index").tagName).toBe("STRONG");

  await user.click(toggle);
  expect(shareChat).toHaveBeenCalledExactlyOnceWith("task-id", { through: 5 });
  expect(await dialog.findByRole("textbox")).toHaveProperty("value", link);
  await user.click(dialog.getByRole("button", { name: "Copy link" }));
  expect(await navigator.clipboard.readText()).toBe(link);

  await user.click(toggle);
  expect(stopSharingChat).toHaveBeenCalledExactlyOnceWith("task-id");
  await vi.waitFor(() => expect(dialog.queryByRole("textbox")).toBeNull());
});

it("offers to update an older copy, and says why when that fails", async () => {
  const shareChat = vi
    .fn<AgentFactoryClient["shareChat"]>()
    .mockRejectedValueOnce(new ApiError(409, "conflict", "The chat changed."))
    .mockResolvedValueOnce({ share, preview });
  const user = openChat({
    chatShare: async () => ({ share: { ...share, outdated: true }, preview }),
    shareChat,
  });
  await user.type(await screen.findByRole("textbox", { name: "Message the agents" }), "/share");
  await user.keyboard("{Enter}");
  const dialog = within(await screen.findByRole("dialog", { name: "Share chat" }));
  const update = await dialog.findByRole("button", { name: "Update shared copy" });
  await user.click(update);
  expect((await dialog.findByRole("alert")).textContent).toContain("The chat changed.");
  await user.click(update);
  await vi.waitFor(() =>
    expect(dialog.queryByRole("button", { name: "Update shared copy" })).toBeNull(),
  );
  expect(dialog.getByRole("textbox")).toHaveProperty("value", link);
});

it("can load the dialog again after a failure, and closes it", async () => {
  const chatShare = vi
    .fn<AgentFactoryClient["chatShare"]>()
    .mockRejectedValueOnce(new ApiError(400, "invalid_request", "Not now."))
    .mockResolvedValueOnce({ share: null, preview });
  const user = openChat({ chatShare });
  await user.click(await screen.findByRole("button", { name: "Share" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not now.");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("switch");
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("waits for a first answer before a chat can be shared", async () => {
  const user = openChat({ chatShare: async () => ({ share: null, preview: null }) });
  await user.click(await screen.findByRole("button", { name: "Share" }));
  await screen.findByText("You can share this chat after its first answer.");
  expect(screen.queryByRole("switch")).toBeNull();
});

it.each([
  ["a sub-agent's chat", { agent: { parentId: crypto.randomUUID(), name: "Scout", ordinal: 0 } }],
  ["an older task", { workflow: undefined }],
])("does not offer to share %s", async (_, task) => {
  openChat({}, task);
  await screen.findByRole("button", { name: "Chat options" });
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
});

const openLink = (sharedChat: AgentFactoryClient["sharedChat"]) =>
  renderPage(<SharedChatPage />, {
    path: "/s/:token",
    route: "/s/" + token,
    client: { sharedChat },
  });

it("shows a shared chat read-only under the name of whoever shared it", async () => {
  const sharedChat = vi.fn<AgentFactoryClient["sharedChat"]>(async () => ({
    title: "Slow checkout",
    sharedBy: "Ada",
    sharedAt: at,
    messages: [...messages, { seq: 9, at, role: "stopped" }],
  }));
  openLink(sharedChat);
  await screen.findByRole("heading", { name: "Slow checkout" });
  expect(sharedChat).toHaveBeenCalledWith(token);
  screen.getByText(/^Shared by Ada · .+ · Read-only$/);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  screen.getByText("This ended without a finished answer.");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open your chat" })).toBeNull();
});

it("leads the owner from the copy back to the chat", async () => {
  const chatId = crypto.randomUUID();
  openLink(async () => ({ title: "Mine", sharedBy: "Pat", sharedAt: at, chatId, messages }));
  const back = await screen.findByRole("link", { name: "Open your chat" });
  expect(back.getAttribute("href")).toBe("/c/" + chatId);
  screen.getByText(/^Shared by you/);
});

it("says so when a link no longer works, and lets other failures be retried", async () => {
  const gone = openLink(async () => {
    throw new ApiError(404, "not_found", "This chat is not shared.");
  });
  await screen.findByText("This chat isn’t shared");
  gone.unmount();

  const sharedChat = vi
    .fn<AgentFactoryClient["sharedChat"]>()
    .mockRejectedValueOnce(new ApiError(500, "internal", "Internal error."))
    .mockResolvedValueOnce({ title: "Back", sharedBy: "Ada", sharedAt: at, messages });
  openLink(sharedChat);
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Back" });
});
