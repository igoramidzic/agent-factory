// @vitest-environment jsdom
import type {
  EventDto,
  JiraAction,
  PluginDecision,
  PluginStatus,
  ReplyAction,
} from "@af/core/api-contract";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { draftKey, readDraft } from "../src/lib/drafts";
import { QueueEditor } from "../src/components/message-queue";
import { Markdown } from "../src/components/markdown";
import { PluginActions } from "../src/components/plugin-actions";
import { TaskComposer } from "../src/components/task-composer";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/activity";
import { TaskPage } from "../src/pages/task";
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
    catalog: async () => ({
      tlas: [],
      workspaceEnvironments: true,
      projects: true,
      chatWorkspace: true,
    }),
    plugins: vi.fn(async () => ({ plugins: [jira] })),
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
  };
  renderPage(
    <ComposerDock>
      <TaskComposer />
    </ComposerDock>,
    { route, client },
  );
  return {
    client,
    user: userEvent.setup(),
    input: screen.getByRole("textbox", { name: "Message" }),
  };
}
const message = () => screen.getByRole("textbox", { name: "Message" });
const draft = draftKey("", "me");

function expectJiraChip() {
  const chip = within(message()).getByText("Jira").closest('[contenteditable="false"]');
  expect(chip?.querySelector("svg path[fill]")).toBeTruthy();
  expect(message().textContent).not.toContain("@Jira");
}

it("inserts Jira at the caret and preserves a mixed-case request without a repository", async () => {
  const { user, input, client } = setup();
  await user.type(input, "Check dev@jira.test and ");
  expect(client.plugins).not.toHaveBeenCalled();
  await user.keyboard("@jI");
  await screen.findByRole("option", { name: /Jira Search and update issues/ });
  await user.keyboard("{Tab}DEV-1");
  expectJiraChip();
  expect(message().textContent).toBe("Check dev@jira.test and Jira DEV-1");
  expect(document.activeElement).toBe(message());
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
  expectJiraChip();
  expect(readDraft(draft).text).toBe("@Jira ");
  expect(screen.getByRole("link", { name: "Connect Jira" }).getAttribute("href")).toBe(
    "/settings/plugins",
  );
});
it("prefills an empty draft from the plugin page", async () => {
  const { client } = setup(true, "/?plugin=jira");
  await vi.waitFor(() => expect(client.plugins).toHaveBeenCalled());
  expectJiraChip();
  expect(readDraft(draft).text).toBe("@Jira ");
  expect(screen.queryByRole("link", { name: "Jira" })).toBeNull();
});

it.each(["Control", "Meta"])(
  "removes a Jira chip in one keystroke and restores it with %s+Z",
  async (modifier) => {
    const { user, input } = setup();
    await user.type(input, "Check @ji");
    await user.click(await screen.findByRole("option", { name: /Jira Search/ }));
    expectJiraChip();
    await user.keyboard("{Backspace}");
    expect(message()).toHaveProperty("value", "Check ");
    await user.keyboard("{" + modifier + ">}z{/" + modifier + "}DEV-42");
    expectJiraChip();
    expect(message().textContent).toBe("Check Jira DEV-42");
    expect(readDraft(draft).text).toBe("Check @Jira DEV-42");
  },
);

it("keeps a selected Jira chip active when typing directly before its logo", async () => {
  const { user, input, client } = setup();
  await user.type(input, "@ji");
  await user.click(await screen.findByRole("option", { name: /Jira Search/ }));
  window.getSelection()!.collapse(message(), 0);
  await user.keyboard("a");
  expectJiraChip();
  expect(message().textContent).toBe("aJira ");
  await user.keyboard("sk ");
  expect(message().textContent).toBe("ask Jira ");
  expect(readDraft(draft).text).toBe("ask @Jira ");
  await user.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(client.createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "ask @Jira" }),
    ),
  );
});

it("preserves a Jira chip when pasting before it or typing immediately after it", async () => {
  const { user } = setup(true, "/?plugin=jira");
  window.getSelection()!.collapse(message(), 0);
  await user.paste("Check");
  expectJiraChip();
  expect(message().textContent).toBe("CheckJira ");
  await user.keyboard("{Control>}z{/Control}");
  expectJiraChip();
  expect(readDraft(draft).text).toBe("@Jira ");
  window.getSelection()!.collapse(message(), 1);
  await user.keyboard("DEV-3");
  expectJiraChip();
  expect(message().textContent).toBe("JiraDEV-3 ");
});

it("allows adjacent text on both sides of the same plugin and restores it on undo", async () => {
  const { user } = setup(true, "/?plugin=jira");
  window.getSelection()!.collapse(message(), 0);
  await user.keyboard("abc");
  window.getSelection()!.collapse(message(), 2);
  await user.keyboard("xyz");
  expect(message().textContent).toBe("abcJiraxyz ");
  expectJiraChip();
  window.getSelection()!.collapse(message(), 1);
  await user.keyboard("{Delete}");
  expect(message()).toHaveProperty("value", "abcxyz ");
  await user.keyboard("{Meta>}z{/Meta}");
  expectJiraChip();
  expect(message().textContent).toBe("abcJiraxyz ");
});

it("keeps file queries editable and recognizes a finished Jira mention typed by hand", async () => {
  const { user, input } = setup();
  await user.type(input, "Look at @jira.ts and @jIrA ");
  expectJiraChip();
  await user.keyboard("DEV-1");
  expect(message().textContent).toBe("Look at @jira.ts and Jira DEV-1");
  expect(readDraft(draft).text).toBe("Look at @jira.ts and @jIrA DEV-1");
});

it("restores file and Jira chips together and copies their original prompt text", async () => {
  const text = 'Compare @"src/Jira.ts" with @Jira DEV-8';
  localStorage.setItem(draft, JSON.stringify({ text }));
  const { user } = setup();
  await screen.findByTitle("src/Jira.ts");
  expectJiraChip();
  expect(message().textContent).toBe("Compare Jira.ts with Jira DEV-8");
  await user.keyboard("{Control>}a{/Control}");
  expect((await user.copy())?.getData("text/plain")).toBe(text);
});

it("keeps plugin text inside quoted file paths separate from real mentions", async () => {
  localStorage.setItem(
    draft,
    JSON.stringify({ text: 'Check @"notes @Jira file.md" and @Jira DEV-9' }),
  );
  setup();
  await screen.findByTitle("notes @Jira file.md");
  expect(within(message()).getAllByText("Jira")).toHaveLength(1);
  expect(message().textContent).toBe("Check notes @Jira file.md and Jira DEV-9");
});

it("edits an existing queued Jira mention and saves the plain prompt", async () => {
  const user = userEvent.setup();
  const entry = { seq: 4, text: "Check @Jira DEV-3" };
  const onAction = vi.fn();
  renderPage(
    <QueueEditor
      plugins
      message={entry}
      messages={[entry]}
      onAction={onAction}
      onCancel={vi.fn()}
    />,
    {
      client: {
        plugins: async () => ({ plugins: [{ id: "jira", configured: true, connected: true }] }),
      },
    },
  );
  const box = screen.getByRole("textbox", { name: "Message the agents" });
  expect(within(box).getByText("Jira").closest('[contenteditable="false"]')).toBeTruthy();
  await user.keyboard(" please{Enter}");
  expect(onAction).toHaveBeenCalledExactlyOnceWith({
    action: "edit",
    seq: 4,
    text: "Check @Jira DEV-3 please",
  });
});

function renderProposals() {
  const writes: JiraAction["write"][] = [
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
  const actions: JiraAction[] = writes.map((write) => ({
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
  await user.click(comment.getByRole("button", { name: "Add comment" }));
  expect(decide).toHaveBeenCalledExactlyOnceWith("chat", {
    id: actions[0]!.id,
    decision: "confirm",
  });
  expect((await comment.findByRole("link", { name: "APP-1" })).getAttribute("href")).toBe(
    site + "/browse/APP-1",
  );
  expect(comment.queryByRole("button", { name: /^(Add comment|Not now)$/ })).toBeNull();
  const create = within(screen.getByRole("region", { name: "Create Bug in DEV" }));
  create.getByRole("button", { name: "Create issue" });
  await user.click(create.getByRole("button", { name: "Not now" }));
  await create.findByText("Not saved");
  within(screen.getByRole("region", { name: "Move APP-3 to Done" })).getByRole("button", {
    name: "Move issue",
  });
  const update = within(screen.getByRole("region", { name: "Update APP-2" }));
  await user.click(update.getByRole("button", { name: "Update issue" }));
  await update.findByText("Reconnect Jira");
  expect(decide).toHaveBeenCalledTimes(3);
});

it("labels the demo in the menu without a second badge after connecting", async () => {
  const { user, input } = setup(true, "/", true);
  await user.type(input, "@ji");
  await user.click(
    await screen.findByRole("option", { name: /Jira demo Search and update issues/ }),
  );
  expectJiraChip();
  expect(readDraft(draft).text).toBe("@Jira ");
  expect(screen.queryByRole("link", { name: /Jira demo/ })).toBeNull();
});

it("identifies the shared board before confirmation and links to the saved issue", async () => {
  const user = userEvent.setup();
  let action: JiraAction = {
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
  await screen.findByRole("heading", { name: "Comment on CODI-101 · Jira demo · CODI" });
  expect(decide).not.toHaveBeenCalled();
  const add = screen.getByRole("button", { name: "Add comment" });
  expect(add.title).toBe("Everyone on the demo board will see it");
  await user.click(add);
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

function renderReply(changes: Partial<ReplyAction> = {}, answer: Partial<ReplyAction> = {}) {
  let action: ReplyAction = {
    plugin: "github",
    id: crypto.randomUUID(),
    site: "https://github.com",
    status: "pending",
    result: null,
    write: {
      action: "reply",
      repoId: crypto.randomUUID(),
      number: 42,
      thread: "7",
      to: { author: "sam", body: "Rename this?", url: "https://github.com/a/b/pull/42#7" },
      body: "It matches the API.\n<!-- not hidden -->",
    },
    ...changes,
  };
  const decide = vi.fn(async (_id: string, _body: PluginDecision) => {
    action = { ...action, ...answer };
    return action;
  });
  renderPage(<PluginActions taskId="chat" ids={[action.id]} />, {
    client: { pluginActions: async () => [action], decidePluginAction: decide },
  });
  return { user: userEvent.setup(), decide, id: action.id };
}

it("does not offer a reply about a change before that is pushed", async () => {
  renderReply({ status: "waiting" });
  await screen.findByText("I drafted a reply to sam. You can send it once the change is pushed.");
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByText(/It matches the API/)).toBeNull();
});

it("shows a reply that waited for a push after that push, and only there", async () => {
  const [waited, ready] = [crypto.randomUUID(), crypto.randomUUID()];
  const reply = (id: string, author: string): ReplyAction => ({
    ...{ plugin: "github", id, site: "https://github.com", status: "pending", result: null },
    write: {
      ...{ action: "reply", repoId: crypto.randomUUID(), number: 42, thread: author },
      ...{ to: { author, body: "Why?", url: null }, body: "Because." },
    },
  });
  const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]) => ({
    ...{ seq, type, payload, taskId: "chat", createdAt: "2026-01-01T00:00:00Z" },
  });
  const push = (phase: string, extra = {}) => ({
    ...{ id: waited, actor: "me", revision: ready, phase, operation: "commit", branch: "topic" },
    ...{ target: "main", repository: "app", pushed: phase === "published", ...extra },
  });
  const events = [
    event(1, "task.completed", {
      ...{ turn: 1, messageId: "answer-1", summary: "Renamed it." },
      pluginActionIds: [waited, ready],
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    }),
    event(2, "user.message", { text: "Commit these changes with a clear message and push them." }),
    event(3, "publication", push("pushing")),
    event(4, "publication", push("published", { pluginActionIds: [waited] })),
  ];
  renderPage(<Timeline items={buildTimeline(events)} />, {
    client: { pluginActions: async () => [reply(waited, "sam"), reply(ready, "kim")] },
  });
  await screen.findByRole("region", { name: "Reply to sam on #42" });
  const request = screen.getByText(/^Commit these changes/);
  const place = (name: string) =>
    request.compareDocumentPosition(screen.getByRole("region", { name }));
  expect(place("Reply to kim on #42")).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  expect(place("Reply to sam on #42")).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("shows what a reply answers and its exact text, and sends it only when asked to", async () => {
  const { user, decide, id } = renderReply(
    {},
    { status: "completed", result: { url: "https://github.com/a/b/pull/42#8" } },
  );
  const card = within(await screen.findByRole("region", { name: "Reply to sam on #42" }));
  card.getByRole("heading", { name: "Reply to sam on #42" });
  expect(card.getByRole("link", { name: "“Rename this?”" }).getAttribute("href")).toBe(
    "https://github.com/a/b/pull/42#7",
  );
  expect(card.getByText(/It matches the API/).textContent).toContain("<!-- not hidden -->");
  const reply = card.getByRole("button", { name: "Send reply" });
  expect(reply.title).toBe("Posts from your account on github.com");
  expect(decide).not.toHaveBeenCalled();
  await user.click(reply);
  expect(decide).toHaveBeenCalledExactlyOnceWith("chat", { id, decision: "confirm" });
  await card.findByText("Sent");
  expect(card.getByRole("link", { name: "View reply" }).getAttribute("href")).toBe(
    "https://github.com/a/b/pull/42#8",
  );
  expect(card.queryByRole("button", { name: /Send|Not now|Dismiss/ })).toBeNull();
});

it.each(["dismissed", "expired", "completed"] as const)(
  "keeps a %s reply as it was, with nothing to open",
  async (status) => {
    const { user } = renderReply({}, { status });
    const region = await screen.findByRole("region", { name: "Reply to sam on #42" });
    const card = within(region);
    await user.click(card.getByRole("button", { name: "Not now" }));
    await card.findByText(
      { dismissed: "Not sent", expired: "Not sent, the chat went on", completed: "Sent" }[status],
    );
    expect(document.activeElement).toBe(region);
    card.getByRole("heading", { name: "Reply to sam on #42" });
    card.getByRole("link", { name: "“Rename this?”" });
    card.getByText(/It matches the API/);
    expect(card.queryByRole("button")).toBeNull();
  },
);

/** A chat in which the person confirmed the first of two replies. */
function renderConfirmed(status: ReplyAction["status"], url: string | null = null) {
  const reply = (author: string, changes: Partial<ReplyAction> = {}): ReplyAction => ({
    ...{ plugin: "github", id: crypto.randomUUID(), site: "https://github.com" },
    ...{ status: "pending", result: null },
    write: {
      ...{ action: "reply", repoId: crypto.randomUUID(), number: 42, thread: author },
      ...{ to: { author, body: "Why?", url: null }, body: `Because of ${author}.` },
    },
    ...changes,
  });
  const actions = [reply("sam", { status, ...(url && { result: { url } }) }), reply("kim")];
  const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]) => ({
    ...{ seq, type, payload, taskId: "chat", createdAt: "2026-01-01T00:00:00Z" },
  });
  renderPage(
    <Timeline
      items={buildTimeline([
        event(1, "task.completed", {
          ...{ turn: 1, messageId: "answer-1", summary: "Here are two replies." },
          pluginActionIds: actions.map(({ id }) => id),
          usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
        }),
        event(2, "draft.confirmed", {
          pluginActionId: actions[0]!.id,
          text: "Send the reply to sam.",
        }),
      ])}
    />,
    { client: { pluginActions: async () => actions } },
  );
}

it("shows a sent reply as said in the chat, with what came of it below", async () => {
  renderConfirmed("completed", "https://github.com/a/b/pull/42#8");
  const card = within(await screen.findByRole("region", { name: "Reply to sam on #42" }));
  card.getByText("Because of sam.");
  card.getByText("Sent");
  const said = screen.getByText("Send the reply to sam.");
  const outcome = screen.getByText("I sent the reply on GitHub.");
  expect(said.compareDocumentPosition(outcome)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // The link is where the answer is, and only there.
  expect(card.queryByRole("link", { name: "View reply" })).toBeNull();
  expect(screen.getByRole("link", { name: "View reply" }).getAttribute("href")).toBe(
    "https://github.com/a/b/pull/42#8",
  );
  // The other one can still be sent.
  within(screen.getByRole("region", { name: "Reply to kim on #42" })).getByRole("button", {
    name: "Send reply",
  });
});

it("shows the message as soon as it is sent, while the host is still answering", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const id = crypto.randomUUID();
  let action: ReplyAction = {
    ...{ plugin: "github", id, site: "https://github.com", status: "pending", result: null },
    write: {
      ...{ action: "reply", repoId: crypto.randomUUID(), number: 42, thread: "7" },
      ...{ to: { author: "sam", body: "Why?", url: null }, body: "Because." },
    },
  };
  const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]) => ({
    ...{ seq, type, payload, taskId: "chat", createdAt: "2026-01-01T00:00:00Z" },
  });
  let push = (_: EventDto) => {};
  let answer = (_: ReplyAction) => {};
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/chat",
    client: {
      getTask: async () =>
        taskDetail({ id: "chat", workflow: "conversation", status: "completed" }),
      listTasks: async () => ({ tasks: [] }),
      listEvents: async () => ({
        events: [
          event(1, "task.completed", {
            ...{ turn: 1, messageId: "answer-1", summary: "Here is a reply." },
            pluginActionIds: [id],
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
          }),
        ],
      }),
      streamEvents: async function* () {
        while (true) yield await new Promise<EventDto>((resolve) => (push = resolve));
      },
      pluginActions: async () => [action],
      decidePluginAction: () => new Promise((resolve) => (answer = resolve)),
    },
  });
  const user = userEvent.setup();
  const send = await screen.findByRole("button", { name: "Send reply" });
  // The reader is further up, and is taken to what they just said.
  const history = screen
    .getByRole("list", { name: "Activity" })
    .closest("[data-slot=task-history]")!;
  Object.defineProperty(history, "scrollHeight", { value: 2000 });
  history.scrollTop = 100;
  fireEvent.scroll(history);
  await user.click(send);
  expect(history.scrollTop).toBe(100);
  action = { ...action, status: "sending" };
  const said = { pluginActionId: id, text: "Send the reply to sam." };
  await act(async () => push(event(2, "draft.confirmed", said)));
  await waitFor(() => expect(history.scrollTop).toBe(2000));
  await screen.findByText("Send the reply to sam.");
  await screen.findByText("Sending to GitHub…");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Send reply" })).toBeNull());
  screen.getByText("Because.");
  action = { ...action, status: "completed", result: { url: "https://github.com/a/b/pull/42#8" } };
  await act(async () => answer(action));
  await screen.findByText("I sent the reply on GitHub.");
  screen.getByText("Because.");
});

it("says under the message that a reply is on its way, or did not arrive", async () => {
  renderConfirmed("sending");
  await screen.findByText("Sending to GitHub…");
  const card = within(screen.getByRole("region", { name: "Reply to sam on #42" }));
  card.getByText("Because of sam.");
  expect(card.queryByRole("status")).toBeNull();
  expect(card.queryByRole("button")).toBeNull();
  cleanup();
  renderConfirmed("rejected");
  await screen.findByText(/^GitHub refused this reply/);
  expect(screen.queryByText("Sent")).toBeNull();
});

it("says when a reply was refused or may not have arrived, and keeps its text at hand", async () => {
  renderReply({ plugin: "gitlab", site: "https://code.test/gitlab", status: "uncertain" });
  const card = within(await screen.findByRole("region", { name: "Reply to sam on !42" }));
  card.getByText("Couldn’t verify this reply. Check GitLab before asking again.");
  card.getByText(/It matches the API/);
  card.getByRole("link", { name: "View comment" });
  expect(card.queryByRole("button")).toBeNull();
});

it("names the person's own GitLab as the place a reply goes to", async () => {
  renderReply({ plugin: "gitlab", site: "https://code.test/gitlab" });
  const reply = await screen.findByRole("button", { name: "Send reply" });
  expect(reply.title).toBe("Posts from your account on code.test");
});
