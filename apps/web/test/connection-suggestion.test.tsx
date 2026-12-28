// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, PluginStatus } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { pluginsKey } from "../src/hooks/use-plugins";
import * as redirect from "../src/lib/redirect-sign-in";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const task = taskDetail({
  status: "completed",
  workflow: "conversation",
  turns: 1,
  repo: null,
  chat: {
    intent: "ask",
    execute: false,
    edit: false,
    images: false,
    autoSelectAvailable: true,
    repositories: [],
  },
});
const request = "Open a merge request for the login fix.";
const message = "GitLab is connected now.\n\n" + request;
const answer: EventDto = {
  seq: 10,
  type: "task.completed",
  taskId: task.id,
  createdAt: "2026-12-28T10:00:00Z",
  payload: {
    turn: 1,
    messageId: "m1",
    summary: "Connect GitLab below, and I’ll go on from there.",
    connect: "gitlab",
    continueRequest: request,
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
  },
};
const site = "https://gitlab.example.test";
const oauth = { url: site, clientId: "app", scope: "api" };

function open(
  given: Partial<PluginStatus> = {},
  { shown = task, queryClient }: { shown?: typeof task; queryClient?: QueryClient } = {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  let status: PluginStatus = { id: "gitlab", configured: true, connected: false, site, ...given };
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  const connectGitLab = vi.fn<AgentFactoryClient["connectGitLab"]>(async () => {
    status = { ...status, connected: true };
    return { ok: true };
  });
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    ...(queryClient && { queryClient }),
    client: {
      getTask: async () => shown,
      listEvents: async () => ({ events: [answer] }),
      async *streamEvents() {
        yield await new Promise<EventDto>(() => {});
      },
      plugins: async () => ({ plugins: [status] }),
      sendMessage,
      connectGitLab,
    },
  });
  return { sendMessage, connectGitLab, user: userEvent.setup() };
}
const card = () => screen.findByRole("group", { name: "Connect GitLab" });
const said = (text: string): unknown[] => [task.id, expect.objectContaining({ text })];

it("goes to GitLab's own sign-in at once, and remembers the chat", async () => {
  const start = vi.spyOn(redirect, "startRedirectSignIn").mockResolvedValue();
  const { user, sendMessage } = open({ oauth });
  // Nothing but buttons: the agent has said the rest.
  expect((await card()).textContent).toBe("Connect GitLabNot now");
  await user.click(screen.getByRole("button", { name: "Connect GitLab" }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledExactlyOnceWith(
      "gitlab-plugin",
      redirect.gitlabTarget(oauth),
      "me",
      task.id,
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("goes on with the request once, back from GitLab", async () => {
  redirect.resumeChat(task.id);
  const { sendMessage } = open({ oauth, connected: true });
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  // The repository can be chosen by what they asked for, as with a typed message.
  expect(sendMessage.mock.lastCall).toEqual([
    task.id,
    expect.objectContaining({ text: message, turn: { intent: "ask", autoSelect: true } }),
  ]);
  expect(redirect.takeResumed(task.id)).toBe(false);
});

it("offers to go on when they connected it in the settings", async () => {
  redirect.resumeChat("another chat");
  const { user, sendMessage } = open({ connected: true });
  expect((await card()).textContent).toBe("Continue with GitLab");
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Continue with GitLab" }));
  await waitFor(() => expect(sendMessage.mock.calls).toEqual([said(message)]));
});

it("takes an access token where GitLab has no sign-in for it, then goes on", async () => {
  const { user, sendMessage, connectGitLab } = open();
  connectGitLab.mockRejectedValueOnce(new ApiError(400, "gitlab_refused", "It needs api."));
  await user.click(within(await card()).getByRole("button", { name: "Connect GitLab" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect GitLab" });
  await user.type(within(dialog).getByLabelText("Access token"), "glpat-secret");
  await user.click(within(dialog).getByRole("button", { name: "Connect" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("It needs api.");
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(sendMessage.mock.calls).toEqual([said(message)]));
  expect(connectGitLab).toHaveBeenLastCalledWith({ token: "glpat-secret" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("says no in the chat, and can be put away without a word", async () => {
  const { user, sendMessage } = open();
  await user.click(within(await card()).getByRole("button", { name: "Not now" }));
  const no = "I don’t want to connect GitLab now.";
  await waitFor(() => expect(sendMessage.mock.calls).toEqual([said(no)]));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Connect GitLab" })).toBeNull());
});

it("has no way to do without GitLab where the chat works in repositories on it", async () => {
  const { user, sendMessage } = open(
    {},
    { shown: { ...task, tla: "PAY", repo: "ledger", chat: { ...task.chat!, repositories: [] } } },
  );
  expect((await card()).textContent).toBe("Connect GitLab");
  await user.click(screen.getByRole("button", { name: "Dismiss suggestion" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Connect GitLab" })).toBeNull());
  expect(sendMessage).not.toHaveBeenCalled();
});

it("asks to connect it again when the page still takes it as connected", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const known: PluginStatus = { id: "gitlab", configured: true, connected: true, site };
  queryClient.setQueryData(pluginsKey("me"), { plugins: [known] });
  open({}, { queryClient });
  // GitLab refused the account during this very answer.
  expect((await card()).textContent).toBe("Connect GitLabNot now");
});
