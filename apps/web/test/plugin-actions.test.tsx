// @vitest-environment jsdom
import type { PluginAction, PluginDecision, PluginStatus } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { Markdown } from "../src/components/markdown";
import { PluginActions } from "../src/components/plugin-actions";
import { TaskComposer } from "../src/components/task-composer";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/activity";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const site = "https://demo.atlassian.net";
function setup(connected = true, route = "/", demo = false) {
  const jira: PluginStatus = {
    id: "jira",
    configured: true,
    connected,
    ...(demo ? { demo: true } : { site }),
  };
  const client = {
    catalog: async () => ({ tlas: [], workspaceEnvironments: true, chatWorkspace: true }),
    plugins: vi.fn(async () => ({ plugins: [jira] })),
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
  };
  renderPage(<TaskComposer />, { route, client });
  return {
    client,
    user: userEvent.setup(),
    input: screen.getByRole("textbox", { name: "Message" }),
  };
}
it("inserts Jira at the caret and preserves a mixed-case request without a repository", async () => {
  const { user, input, client } = setup();
  await user.type(input, "Check dev@jira.test and ");
  expect(client.plugins).not.toHaveBeenCalled();
  await user.keyboard("@jI");
  await screen.findByRole("option", { name: /Jira Search and update issues/ });
  await user.keyboard("{Tab}DEV-1");
  expect(input).toHaveProperty("value", "Check dev@jira.test and @Jira DEV-1");
  expect(screen.queryByRole("link", { name: "Jira" })).toBeNull();
  await user.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(client.createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "Check dev@jira.test and @Jira DEV-1" }),
    ),
  );
});
it("points disconnected mentions to plugin settings", async () => {
  const { user, input } = setup(false);
  await user.type(input, "@");
  await user.click(await screen.findByRole("option", { name: /Jira Connect in Settings/ }));
  expect(input).toHaveProperty("value", "@Jira ");
  expect(screen.getByRole("link", { name: "Connect Jira" }).getAttribute("href")).toBe(
    "/settings/plugins",
  );
});
it("prefills an empty draft from the plugin page", async () => {
  const { input, client } = setup(true, "/?plugin=jira");
  expect(input).toHaveProperty("value", "@Jira ");
  await vi.waitFor(() => expect(client.plugins).toHaveBeenCalled());
});

function renderProposals() {
  const writes: PluginAction["write"][] = [
    { action: "comment", issue: "APP-1", body: "Ready for review." },
    {
      action: "create",
      project: "DEV",
      issueType: "Bug",
      summary: "Fix issue",
      description: "Details",
      assignee: "user-1",
    },
    { action: "update", issue: "APP-2", assignee: null },
    { action: "transition", issue: "APP-3", transitionId: "6", transitionName: "Done" },
  ];
  const actions: PluginAction[] = writes.map((write) => ({
    plugin: "jira",
    write,
    id: crypto.randomUUID(),
    site,
    status: "pending",
    result: null,
  }));
  const decide = vi.fn(async (_id: string, body: PluginDecision) => {
    const action = actions.find((a) => a.id === body.id)!;
    if (body.decision === "dismiss") action.status = "dismissed";
    else if (action.write.action === "comment") {
      action.status = "completed";
      action.result = { key: "APP-1", url: site + "/browse/APP-1" };
    } else throw Error("Reconnect Jira");
    return { ...action };
  });
  const items = buildTimeline([
    {
      seq: 1,
      taskId: "chat",
      type: "task.completed",
      createdAt: "2026-01-01T00:00:00Z",
      payload: {
        turn: 1,
        messageId: "answer-1",
        summary: "Check the details.",
        pluginActionIds: actions.map((a) => a.id),
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    },
  ]);
  const list = vi.fn(async () => actions.map((a) => ({ ...a })));
  renderPage(<Timeline items={items} />, {
    client: { pluginActions: list, decidePluginAction: decide },
  });
  return { user: userEvent.setup(), decide, list, actions };
}

it("shows each server proposal under the answer and confirms only the selected ID", async () => {
  const { user, decide, list, actions } = renderProposals();
  const comment = within(await screen.findByRole("region", { name: "Comment on APP-1" }));
  expect(list).toHaveBeenCalledWith("chat");
  expect(decide).not.toHaveBeenCalled();
  comment.getByText("Ready for review.");
  screen.getByText("Details");
  screen.getByText("user-1");
  screen.getByText("Unassigned");
  screen.getByText("Transition ID 6");
  await user.click(comment.getByRole("button", { name: "Confirm" }));
  expect(decide).toHaveBeenCalledExactlyOnceWith("chat", {
    id: actions[0]!.id,
    decision: "confirm",
  });
  expect((await comment.findByRole("link", { name: "APP-1" })).getAttribute("href")).toBe(
    site + "/browse/APP-1",
  );
  expect(comment.queryByRole("button")).toBeNull();
  const create = within(screen.getByRole("region", { name: "Create Bug in DEV" }));
  await user.click(create.getByRole("button", { name: "Dismiss" }));
  await create.findByText("Dismissed");
  const update = within(screen.getByRole("region", { name: "Update APP-2" }));
  await user.click(update.getByRole("button", { name: "Confirm" }));
  await update.findByText("Reconnect Jira");
  expect(decide).toHaveBeenCalledTimes(3);
});

it("labels the demo in the menu without a second badge after connecting", async () => {
  const { user, input } = setup(true, "/", true);
  await user.type(input, "@ji");
  await user.click(
    await screen.findByRole("option", { name: /Jira demo Search and update issues/ }),
  );
  expect(input).toHaveProperty("value", "@Jira ");
  expect(screen.queryByRole("link", { name: /Jira demo/ })).toBeNull();
});

it("identifies the shared board before confirmation and links to the saved issue", async () => {
  const user = userEvent.setup();
  let action: PluginAction = {
    plugin: "jira",
    id: crypto.randomUUID(),
    write: { action: "comment", issue: "CODI-101", body: "Ready for review." },
    site: "demo",
    status: "pending",
    result: null,
  };
  const decide = vi.fn(async () => {
    action = {
      ...action,
      status: "completed",
      result: { key: "CODI-101", url: "/jira?issue=101" },
    };
    return action;
  });
  renderPage(<PluginActions taskId="chat" ids={[action.id]} />, {
    client: { pluginActions: async () => [action], decidePluginAction: decide },
  });
  await screen.findByText("Jira demo · CODI");
  screen.getByText("Review before updating the shared demo board");
  expect(decide).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await screen.findByText("Saved on the demo board");
  const issue = screen.getByRole("link", { name: "CODI-101" });
  expect(issue.getAttribute("href")).toBe("/jira?issue=101");
  expect(issue.hasAttribute("target")).toBe(false);
});

it("keeps demo links under the deployment path and leaves external Jira links alone", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter basename="/boxes" initialEntries={["/boxes/"]}>
      <Markdown text="[CODI-101](/jira?issue=101) [APP-1](https://test.atlassian.net/browse/APP-1)" />
    </MemoryRouter>,
  );
  expect(html).toContain('href="/boxes/jira?issue=101"');
  expect(html).toContain('href="https://test.atlassian.net/browse/APP-1" target="_blank"');
});
