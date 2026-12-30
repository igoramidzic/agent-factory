// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { ChatRepository, Draft, EventDto, TaskChanges } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const app = { tla: "DEV", repo: "app" };
const lib = { tla: "DEV", repo: "lib" };
const docs = { tla: "DEV", repo: "docs" };
const sha = "a".repeat(40);
const task = taskDetail({
  status: "completed",
  workflow: "conversation",
  turns: 1,
  ...app,
  chat: {
    intent: "edit",
    scopeVersion: 0,
    execute: false,
    edit: true,
    images: false,
    repositories: [app, lib, docs].map((r) => ({ ...r, slug: "team/" + r.repo })),
  },
});

function changesIn(name: string, files: number, extra: Partial<Draft> = {}): TaskChanges {
  const id = crypto.randomUUID();
  return {
    baseBranch: "main",
    baseSha: sha,
    branch: null,
    files: Array.from({ length: files }, (_, i) => ({
      path: `${name}${i}.ts`,
      oldPath: null,
      status: "modified" as const,
      binary: false,
      additions: 2,
      deletions: 1,
      diff: "@@ -1 +1,2 @@\n-old\n+new\n+more",
    })),
    draft: {
      id: task.id,
      publishable: true,
      base: { provider: "github", ref: "main", sha },
      headSha: sha,
      history: [],
      checks: [],
      partial: null,
      latest: [],
      current: {
        id,
        digest: "digest-" + name,
        turn: 1,
        action: "edit",
        createdAt: "today",
        completedAt: "today",
        parent: null,
      },
      ...extra,
    },
  };
}
const event = (
  seq: number,
  type: EventDto["type"],
  payload: Record<string, unknown>,
): EventDto => ({ taskId: task.id, seq, type, createdAt: task.createdAt, payload });

afterEach(() => vi.unstubAllGlobals());
function open(
  own: number,
  client: Partial<AgentFactoryClient> = {},
  libDraft: Partial<Draft> = {},
  answer: Record<string, unknown> = {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  const count = (files: number) => ({ files, additions: files * 2, deletions: files });
  const repositories: TaskChanges["repositories"] = [
    { ...app, slug: "team/app", working: true, ...count(own) },
    { ...lib, slug: "team/lib", working: false, ...count(2) },
    { ...docs, slug: "team/docs", working: false, ...count(0) },
  ];
  const home = changesIn("app", own);
  // Nothing was ever saved there.
  if (!own) delete home.draft;
  const views = { app: home, lib: changesIn("lib", 2, libDraft) };
  const taskChanges = vi.fn(async (_: string, repository?: ChatRepository) => ({
    ...views[(repository?.repo ?? "app") as keyof typeof views],
    repositories,
  }));
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({
        events: [
          event(1, "draft", { phase: "saved", turn: 1, messageId: "m1", revision: sha }),
          event(2, "task.completed", {
            turn: 1,
            messageId: "m1",
            summary: "Changed both.",
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
            ...answer,
          }),
        ],
      }),
      async *streamEvents() {
        yield* [];
      },
      taskChanges,
      ...client,
    },
  });
  return { user: userEvent.setup(), views, taskChanges };
}

it("says where the person cannot push instead of offering to publish there", async () => {
  open(1, {}, { readOnly: true, publishable: undefined });
  const theirs = within(await screen.findByRole("group", { name: "Changes in lib" }));
  expect(theirs.getByText("No push access").title).toContain("You can’t push to this repository");
  expect(theirs.queryByRole("button", { name: /Create PR/ })).toBeNull();
  const own = within(screen.getByRole("group", { name: "Changes in app" }));
  own.getByRole("button", { name: /Create PR/ });
});

it("shows each changed repository's files, and switches between them in Changes", async () => {
  const { user, taskChanges } = open(1);
  const other = await screen.findByRole("region", { name: "Changed 2 files in lib" });
  screen.getByRole("region", { name: "Changed 1 file in app" });
  expect(taskChanges).toHaveBeenCalledWith(task.id, lib);
  expect(taskChanges).not.toHaveBeenCalledWith(task.id, docs);

  await user.click(within(other).getByRole("button", { name: /lib1\.ts/ }));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  const choice = within(panel.getByRole("group", { name: "Repository" }));
  expect(choice.getAllByRole("button")).toHaveLength(2);
  expect(choice.getByRole("button", { name: /^lib/ }).getAttribute("aria-pressed")).toBe("true");
  expect(panel.getAllByText("lib1.ts").length).toBeGreaterThan(0);
  expect(panel.queryByText("app0.ts")).toBeNull();

  await user.click(choice.getByRole("button", { name: /^app/ }));
  expect(panel.getAllByText("app0.ts").length).toBeGreaterThan(0);
  expect(panel.queryByText("lib1.ts")).toBeNull();
});

it("publishes a repository's own draft from its row in the details", async () => {
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  const { user, views } = open(1, { sendMessage });
  const row = within(await screen.findByRole("group", { name: "Changes in lib" }));
  screen.getByRole("group", { name: "Changes in app" });
  await user.click(row.getByRole("button", { name: "Create PR" }));
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        turn: {
          intent: "edit",
          publicationRevision: views.lib.draft!.current!.id,
          createRequest: true,
        },
      }),
    ),
  );
});

it("opens on what was changed elsewhere when the chat moved on without an edit", async () => {
  const { user } = open(0);
  const row = within(await screen.findByRole("group", { name: "Changes in lib" }));
  expect(screen.queryByRole("group", { name: "Changes in app" })).toBeNull();
  await user.click(row.getByTitle("View changes in lib"));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  expect(panel.getAllByText("lib0.ts").length).toBeGreaterThan(0);
});

it("names no repository without changes once another has some", async () => {
  const { user } = open(0);
  const row = within(await screen.findByRole("group", { name: "Changes in lib" }));
  await user.click(row.getByTitle("View changes in lib"));
  const panel = within(await screen.findByRole("complementary", { name: "Changes" }));
  expect(panel.queryByRole("group", { name: "Repository" })).toBeNull();
});

it.each([
  ["beside changes in the first one", 1],
  ["as the only one with changes", 0],
])("offers to publish the repository that the answer is about, %s", async (_, own) => {
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  const revision = crypto.randomUUID();
  const current = { ...changesIn("lib", 2).draft!.current!, id: revision };
  const message = "Raise the limit";
  const request = { title: message, body: "Tests pass." };
  const offer = { revision, digest: current.digest, message, request };
  const { user } = open(own, { sendMessage }, { current }, { publicationOffer: offer });
  const next = within(await screen.findByRole("group", { name: "Publish" }));
  await user.click(next.getByRole("button", { name: "Create PR in lib" }));
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        turn: { intent: "edit", publicationRevision: revision, createRequest: true },
      }),
    ),
  );
});

it("prepares another repository's push by hand, against that repository", async () => {
  const publication = vi
    .fn<AgentFactoryClient["publication"]>()
    .mockResolvedValue(changesIn("lib", 2));
  const { user, views } = open(1, { publication });
  const row = within(await screen.findByRole("group", { name: "Changes in lib" }));
  await user.click(row.getByRole("button", { name: /options/i }));
  await user.click(await screen.findByRole("menuitem", { name: /edit|manual|write/i }));
  const dialog = within(await screen.findByRole("dialog"));
  for (const box of dialog.getAllByRole<HTMLInputElement>("textbox"))
    if (!box.value) await user.type(box, "Raise it");
  await user.click(dialog.getAllByRole("button", { name: /Create|Prepare|Push/ }).at(-1)!);
  await waitFor(() =>
    expect(publication).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({ action: "prepare", revision: views.lib.draft!.current!.id }),
      lib,
    ),
  );
});
