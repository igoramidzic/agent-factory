// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type {
  ChatRequestDto,
  Draft,
  EventDto,
  PublicationOffer,
  TaskChanges,
} from "@af/core/api-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const sha = "a".repeat(40);
const revision = crypto.randomUUID();
const task = taskDetail({
  status: "completed",
  workflow: "conversation",
  turns: 2,
  repo: "app",
  tla: "DEV",
});
const draft: Draft = {
  id: task.id,
  publishable: true,
  base: { provider: "github", ref: "main", sha },
  headSha: sha,
  history: [],
  checks: [],
  partial: null,
  latest: [],
  current: {
    id: revision,
    digest: "digest",
    turn: 2,
    action: "edit",
    createdAt: "today",
    completedAt: "today",
    parent: null,
  },
};
const offer: PublicationOffer = {
  revision,
  digest: "digest",
  message: "Rename the auth flag",
  request: { title: "Rename the auth flag in sign-in", body: "Renames the flag. Tests pass." },
};
const changes: TaskChanges = {
  baseBranch: "main",
  baseSha: sha,
  branch: null,
  draft,
  files: [
    {
      path: "auth.ts",
      oldPath: null,
      status: "modified",
      binary: false,
      additions: 1,
      deletions: 1,
      diff: "@@ -1 +1 @@\n-old\n+new",
    },
  ],
};
const event = (
  seq: number,
  type: EventDto["type"],
  payload: Record<string, unknown>,
): EventDto => ({
  taskId: task.id,
  seq,
  type,
  createdAt: task.createdAt,
  payload,
});
const finished = (turn: number, extra: Record<string, unknown> = {}) =>
  event(turn * 10, "task.completed", {
    turn,
    messageId: "m" + turn,
    summary: "Renamed the flag.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    ...extra,
  });

afterEach(() => vi.unstubAllGlobals());
function open(events: EventDto[], client: Partial<AgentFactoryClient> = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        yield* [];
      },
      taskChanges: async () => changes,
      ...client,
    },
  });
}
const saved = event(5, "draft", { phase: "saved", turn: 2, messageId: "m2", revision });

it("offers the agent's pull request under its answer and in the details, never in the header", async () => {
  const user = userEvent.setup();
  const publication = vi.fn<AgentFactoryClient["publication"]>();
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  open([saved, finished(1), finished(2, { publicationOffer: offer })], {
    publication,
    sendMessage,
  });
  const group = await screen.findByRole("group", { name: "Publish" });
  const inline = within(group);
  // Only the buttons. What was changed is right above them.
  expect(group.textContent).toBe("Create PRNot now");
  const files = screen.getByRole("region", { name: "Changed 1 file" });
  expect(files.compareDocumentPosition(group)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  const details = within(screen.getByRole("region", { name: "Changes" }));
  details.getByRole("button", { name: "Create PR" });
  expect(
    within(screen.getByRole("banner")).queryByRole("button", { name: /Publish|Create PR/ }),
  ).toBeNull();

  await user.click(inline.getByRole("button", { name: "Create PR" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(task.id, {
      text: "Open a pull request with these changes.",
      requestId: expect.any(String) as string,
      turn: { intent: "edit", publicationRevision: revision, createRequest: true },
    }),
  );
  expect(publication).not.toHaveBeenCalled();
  await screen.findByRole("button", { name: "Stop task" });
});

it("opens in one go with its files and next step, without asking the code host", async () => {
  let arrive!: (changes: TaskChanges) => void;
  const summary = new Promise<TaskChanges>((resolve) => (arrive = resolve));
  const taskChanges = vi.fn(async () => changes);
  open([saved, finished(1), finished(2, { publicationOffer: offer })], {
    taskChanges,
    taskChangesSummary: () => summary,
  });
  await screen.findByText("Loading activity…");
  expect(screen.queryByText("Renamed the flag.")).toBeNull();
  arrive({ ...changes, files: changes.files.map((file) => ({ ...file, diff: null })) });
  await screen.findAllByText("Renamed the flag.");
  screen.getByRole("group", { name: "Publish" });
  const files = within(screen.getByRole("region", { name: "Changed 1 file" }));
  expect(taskChanges).not.toHaveBeenCalled();

  await userEvent.setup().click(files.getByRole("button", { name: /auth\.ts/ }));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  await panel.findByText("new");
  expect(taskChanges).toHaveBeenCalledOnce();
});

it("still opens the chat when its changes cannot be read", async () => {
  open([saved, finished(1), finished(2)], {
    taskChangesSummary: async () => {
      throw new Error("Down");
    },
  });
  await screen.findAllByText("Renamed the flag.");
  expect(screen.queryByRole("region", { name: /^Changed/ })).toBeNull();
});

it.each([
  ["missing", "Create PR", "finish"],
  ["missing", "Check again", "reconcile"],
  ["uncertain", "Check again", "reconcile"],
] as const)("recovers a %s request with %s, and no dialog", async (phase, name, action) => {
  const receipt = {
    id: crypto.randomUUID(),
    taskId: task.id,
    actor: "me",
    revision,
    digest: "digest",
    phase,
    branch: "topic",
    target: "main",
    targetHead: sha,
    repository: "app",
    base: draft.base,
    sourceHead: null,
    message: offer.message,
    pushed: true,
    attempted: true,
    createdAt: task.createdAt,
    updatedAt: task.createdAt,
    approval: crypto.randomUUID(),
  };
  const now = { ...changes, draft: { ...draft, publication: receipt } };
  const publication = vi.fn<AgentFactoryClient["publication"]>().mockResolvedValue(now);
  open([saved, finished(1), finished(2), event(21, "publication", receipt)], {
    publication,
    taskChanges: async () => now,
  });
  const inline = within(await screen.findByRole("group", { name: "Publish" }));
  await userEvent.setup().click(inline.getByRole("button", { name }));
  await waitFor(() =>
    expect(publication).toHaveBeenCalledWith(task.id, {
      action,
      id: receipt.id,
      requestId: expect.any(String) as string,
      ...(action === "finish" && { approval: receipt.approval }),
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends the message with the shortcut, and says in the chat why it was refused", async () => {
  const user = userEvent.setup();
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockRejectedValue(new ApiError(409, "conflict", "Draft moved"));
  open([saved, finished(2, { publicationOffer: offer })], { sendMessage });
  await screen.findByRole("group", { name: "Publish" });
  await user.keyboard("{Control>}{Enter}{/Control}");
  await screen.findByText("Draft moved");
  // It can be tried again.
  screen.getByRole("group", { name: "Publish" });
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("tells the agent not to publish yet with Not now", async () => {
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  open([saved, finished(2, { publicationOffer: offer })], { sendMessage });
  await userEvent.setup().click(await screen.findByRole("button", { name: "Not now" }));
  // Nothing in it lets the turn publish.
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(task.id, {
      text: "Don’t open a pull request yet.",
      requestId: expect.any(String) as string,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("group", { name: "Publish" })).toBeNull());
});

it("does not ask again about a stopped publication after a no", async () => {
  const blocked = {
    id: crypto.randomUUID(),
    taskId: task.id,
    actor: "me",
    revision,
    digest: "digest",
    phase: "blocked" as const,
    branch: "topic",
    target: "main",
    targetHead: sha,
    repository: "app",
    base: draft.base,
    sourceHead: null,
    message: offer.message,
    pushed: false,
    attempted: false,
    issue: "No write access.",
    createdAt: task.createdAt,
    updatedAt: task.createdAt,
  };
  const client = {
    sendMessage: async () => ({ ...task, status: "queued" as const }),
    taskChanges: async () => ({ ...changes, draft: { ...draft, publication: blocked } }),
  };
  const events = [saved, finished(2), event(21, "publication", blocked)];
  open(events, client);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Publish" })).toBeNull());

  cleanup();
  open(
    [
      ...events,
      event(22, "user.message", { text: "Don’t open a pull request yet." }),
      finished(3, { summary: "I’ll leave it." }),
    ],
    { ...client, getTask: async () => ({ ...task, turns: 3 }) },
  );
  await screen.findByText("I’ll leave it.");
  await screen.findByRole("button", { name: "Blocked" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
});

it("dismisses the suggestion without losing the action in Changes", async () => {
  const user = userEvent.setup();
  open([saved, finished(2, { publicationOffer: offer })]);
  await user.click(await screen.findByRole("button", { name: "Dismiss publication suggestion" }));
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
  screen.getByRole("button", { name: "Create PR" });

  cleanup();
  open([saved, finished(2, { publicationOffer: offer })]);
  await screen.findByRole("button", { name: "Create PR" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
});

it.each([
  ["github", "PR #15"],
  ["gitlab", "MR !15"],
] as const)("links the published %s request in Changes after reload", async (provider, label) => {
  const base = { ...draft.base, provider };
  const link = { number: 15, url: "https://example.org/request/15" };
  const published = {
    id: crypto.randomUUID(),
    taskId: task.id,
    actor: "me",
    revision,
    digest: "digest",
    phase: "published" as const,
    branch: "topic",
    target: "main",
    targetHead: sha,
    repository: "app",
    base,
    sourceHead: null,
    message: offer.message,
    pushed: true,
    attempted: true,
    createdAt: task.createdAt,
    updatedAt: task.createdAt,
    link,
    operation: provider === "github" ? ("pull-request" as const) : ("merge-request" as const),
  };
  open(
    [
      saved,
      event(6, "user.message", {
        text:
          provider === "github"
            ? "Create a pull request for the current changes."
            : "Create a merge request for the current changes.",
      }),
      event(7, "agent.tool", {
        role: "author",
        messageId: "m2",
        tool: "read_file",
        summary: "Read file",
      }),
      finished(2, { summary: "The request is ready." }),
      event(21, "publication", { ...published, phase: "preparing" }),
      {
        ...event(22, "publication", published),
        createdAt: new Date(Date.parse(task.createdAt) + 12000).toISOString(),
      },
    ],
    {
      taskChanges: async () => ({
        ...changes,
        files: [],
        draft: { ...draft, base, publication: published, published, allChanges: changes.files },
      }),
    },
  );
  const sidebar = within(await screen.findByRole("region", { name: "Changes" }));
  const row = await sidebar.findByRole("link", { name: /(Pull|Merge) request [#!]15/ });
  expect(row.getAttribute("href")).toBe(link.url);
  // All of it is in the request, whose row stands for it.
  expect(sidebar.queryByTitle("View changes")).toBeNull();
  expect(sidebar.queryByRole("button", { name: "Published" })).toBeNull();
  expect(screen.queryByText("No unpublished changes")).toBeNull();
  const user = userEvent.setup();
  expect(screen.queryByText("The request is ready.")).toBeNull();
  expect(screen.getByRole("link", { name: label }).getAttribute("href")).toBe(link.url);
  await user.click(screen.getByRole("button", { name: "Worked for 13s", expanded: false }));
  await user.click(screen.getByRole("button", { name: "Read file", expanded: false }));
  expect(screen.queryByText("Preparing publication")).toBeNull();
  await user.click(sidebar.getByRole("button", { name: /^Options for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "View changes" }));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  await panel.findByText("new");
  expect(panel.queryByText(/Saved ·/)).toBeNull();
});

it.each([
  ["github", "Pull request #15"],
  ["gitlab", "Merge request !15"],
] as const)(
  "opens the published %s request beside the chat from Changes",
  async (provider, label) => {
    const base = { ...draft.base, provider };
    const published = {
      id: crypto.randomUUID(),
      taskId: task.id,
      actor: "me",
      revision,
      digest: "digest",
      phase: "published" as const,
      branch: "topic",
      target: "main",
      targetHead: sha,
      repository: "app",
      base,
      sourceHead: null,
      message: offer.message,
      pushed: true,
      attempted: true,
      createdAt: task.createdAt,
      updatedAt: task.createdAt,
      link: { number: 15, url: "https://example.org/request/15" },
    };
    // Never answers: what the panel shows of a request is covered in requests-panel.test.tsx.
    const taskRequest = vi.fn<AgentFactoryClient["taskRequest"]>(() => new Promise(() => {}));
    open([saved, finished(2)], {
      getTask: async () => ({
        ...task,
        requestsProvider: provider,
        repoUrl: "https://example.org",
      }),
      // It knows more of the request than the panel is told, which reads it for itself.
      chatRequests: async () => ({
        requests: [
          {
            ...published.link,
            chatId: task.id,
            provider,
            repository: "app",
            title: "Rename the flag",
            state: "open",
            draft: false,
            checks: null,
            additions: 1,
            deletions: 1,
          },
        ],
      }),
      taskRequest,
      taskChanges: async () => ({
        ...changes,
        files: [],
        draft: { ...draft, base, publication: published, published, allChanges: changes.files },
      }),
    });
    const details = within(await screen.findByRole("region", { name: "Changes" }));
    await userEvent.click(await details.findByRole("button", { name: label + " Rename the flag" }));
    await screen.findByRole("article", { name: provider === "github" ? "#15" : "!15" });
    expect(taskRequest).toHaveBeenCalledWith(task.id, 15);
    expect(details.queryByRole("link", { name: new RegExp(label) })).toBeNull();
  },
);

it.each([
  ["pushing", true],
  ["pushed", true],
  ["published", false],
  ["blocked", false],
] as const)("keeps the answer open while a commit is %s: %s", async (phase, busy) => {
  const receipt = {
    id: crypto.randomUUID(),
    actor: "me",
    revision,
    operation: "commit",
    phase,
    branch: "topic",
    target: "main",
    repository: "app",
    pushed: phase !== "pushing",
    ...(phase === "published" && { link: { number: 15, url: "https://example.org/request/15" } }),
  };
  open([saved, finished(2), event(21, "publication", receipt)]);
  await screen.findByText("Renamed the flag.");
  expect(screen.queryAllByText("Pushing commit…")).toHaveLength(busy ? 1 : 0);
  // The request has one as well.
  expect(screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(busy ? 1 : 2);
});

it("names the branch of a push that opened no request", async () => {
  const receipt = {
    id: crypto.randomUUID(),
    actor: "me",
    revision,
    operation: "push",
    phase: "published",
    branch: "topic",
    target: "main",
    repository: "app",
    pushed: true,
  };
  open([saved, finished(2), event(21, "publication", receipt)]);
  await screen.findByText("Pushed to topic");
});

it("shows the current step in chat and says there what stopped the publication", async () => {
  const action = {
    id: crypto.randomUUID(),
    taskId: task.id,
    actor: "me",
    revision,
    digest: "digest",
    phase: "preparing" as const,
    branch: "topic",
    target: "main",
    targetHead: sha,
    repository: "app",
    base: draft.base,
    sourceHead: null,
    message: offer.message,
    pushed: false,
    attempted: false,
    createdAt: task.createdAt,
    updatedAt: task.createdAt,
  };
  const cancel = vi.fn<AgentFactoryClient["cancel"]>().mockResolvedValue(task);
  const run = open(
    [saved, finished(2), event(21, "publication", { ...action, operation: "pull-request" })],
    {
      cancel,
      getTask: async () => ({ ...task, status: "running" }),
      taskChanges: async () => ({ ...changes, draft: { ...draft, publication: action } }),
    },
  );
  await screen.findByText("Creating PR…");
  await screen.findByRole("button", { name: "Details" });
  expect(screen.queryByRole("button", { name: "Stop publication" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Checking" })).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Stop task" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(task.id));
  run.unmount();
  const blocked = {
    ...action,
    phase: "blocked" as const,
    issue: "Repository access or write permission is unavailable.",
    evidence: {
      account: "account",
      repository: "app",
      identity: "author",
      tree: sha,
      commit: sha,
      diff: null,
      policy: "host-ci-v1",
      reviewer: "",
      review: "skipped" as const,
      findings: [],
      checks: [],
      timing: { prepare: 1, verify: 0, review: 0 },
      chatChecks: [{ command: "pnpm test", cwd: ".", exitCode: 0 }],
    },
  };
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  open([saved, finished(2), event(21, "publication", action), event(22, "publication", blocked)], {
    sendMessage,
    taskChanges: async () => ({ ...changes, draft: { ...draft, publication: blocked } }),
  });
  await screen.findByText("Repository access or write permission is unavailable.");
  screen.getByText("Nothing was pushed");
  screen.getByText("pnpm test");
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Create PR" }));
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        turn: { intent: "edit", publicationRevision: revision, createRequest: true },
      }),
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends the same follow-up from Changes even without a suggested title", async () => {
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  open([saved, finished(2)], { sendMessage });
  await userEvent.setup().click(await screen.findByRole("button", { name: "Create PR" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the offer to the turn and draft it describes", async () => {
  // An earlier turn's offer stays out of the conversation. The details still publish.
  const earlier = open([saved, finished(1, { publicationOffer: offer }), finished(2)]);
  await screen.findByRole("region", { name: "Changes" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
  earlier.unmount();

  // So does an offer for content the draft no longer holds.
  open([saved, finished(1), finished(2, { publicationOffer: { ...offer, digest: "older" } })]);
  await screen.findByRole("region", { name: "Changes" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
});

it("opens the first checkpoint in Changes while the turn is still running", async () => {
  open([event(1, "draft", { phase: "checkpoint", revision, turn: 2, messageId: "m2" })], {
    getTask: async () => ({ ...task, status: "running" }),
    taskChanges: async () => ({
      ...changes,
      files: [],
      draft: { ...draft, current: null, allChanges: changes.files },
    }),
  });
  const sidebar = within(await screen.findByRole("region", { name: "Changes" }));
  await userEvent.setup().click(await sidebar.findByTitle("View changes"));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  await panel.findByText("new");
  expect(screen.queryByText(/Draft ·/)).toBeNull();
});

it("lists a chat's requests in Changes, the open one first, with its checks", async () => {
  const request = (number: number, extra: Partial<ChatRequestDto> = {}): ChatRequestDto => ({
    chatId: task.id,
    provider: "github",
    repository: "me/demo",
    number,
    title: "Request " + number,
    url: `https://github.com/me/demo/pull/${number}`,
    state: "closed",
    draft: false,
    checks: "failed",
    checkCounts: { passed: 1, total: 2 },
    additions: 15,
    deletions: 0,
    ...extra,
  });
  open([saved, finished(2)], {
    chatRequests: async () => ({
      requests: [
        request(22),
        request(26, {
          state: "open",
          checks: "running",
          checkCounts: { passed: 0, total: 1 },
          additions: 35,
        }),
        request(30, { chatId: "another" }),
      ],
    }),
  });
  const details = within(await screen.findByRole("region", { name: "Changes" }));
  const list = await details.findByRole("list", { name: "Pull and merge requests" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toMatch(/^OpenRequest 26#26\+35−0.*0\/1$/);
  within(rows[0]!).getByTitle("Checks running, 0 of 1 passed");
  // Checks of a request that is done with say nothing useful.
  expect(rows[1]!.textContent).toBe("ClosedRequest 22#22+15−0");
  // What is not in a request yet can still be put in one.
  details.getByTitle("View changes");
  details.getByRole("button", { name: "Create PR" });
});
