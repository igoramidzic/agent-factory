// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { Draft, EventDto, FileDiff, TaskChanges, TaskDetailDto } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { oldTask, taskDetail } from "./task-detail";

const running = taskDetail({ status: "running", finishedAt: null });
const done = taskDetail({ status: "completed" });
const file = (path: string, overrides: Partial<FileDiff> = {}): FileDiff => ({
  path,
  oldPath: null,
  status: "modified",
  binary: false,
  additions: 1,
  deletions: 1,
  diff: `@@ -1 +1 @@\n-old ${path}\n+new ${path}`,
  ...overrides,
});
const revision = {
  id: crypto.randomUUID(),
  turn: 1,
  action: "edit",
  digest: "digest",
  createdAt: running.createdAt,
  completedAt: running.createdAt,
  parent: null,
};
const draft: Draft = {
  id: running.id,
  base: { provider: "git", ref: "main", sha: "a".repeat(40) },
  headSha: "a".repeat(40),
  current: revision,
  history: [revision],
  partial: null,
  latest: [],
  checks: [],
};
/** What a chat changed, which comes with the draft it is saved in. */
const changes = (files: FileDiff[], overrides: Partial<TaskChanges> = {}): TaskChanges => ({
  baseBranch: "main",
  baseSha: "abcdef0123",
  branch: null,
  draft,
  files,
  ...overrides,
});
const saved = (seq: number): EventDto => ({
  taskId: running.id,
  seq,
  type: "draft",
  createdAt: running.createdAt,
  payload: { phase: "saved", revision: revision.id },
});

function open(
  task: TaskDetailDto,
  {
    wide = true,
    events = [],
    ...client
  }: Partial<AgentFactoryClient> & {
    wide?: boolean;
    events?: EventDto[];
  } = {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: wide && media.includes("min-width"),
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
      taskChanges: async () => changes([file("src/a.ts"), file("src/b.ts")]),
      ...client,
    },
  });
}
const panel = () => screen.findByRole("complementary", { name: "Changes" });
/** The row for the changes in the chat's details, which opens them in the panel. */
const row = () => screen.findByTitle("View changes");
const hide = () => screen.getByRole("button", { name: "Hide panel" });

it("shows only the current changes and confirms before resuming interrupted work", async () => {
  const user = userEvent.setup();
  const { id } = revision;
  const partial = { ...revision, id: crypto.randomUUID(), completedAt: null, parent: id };
  const state: Draft = {
    ...draft,
    headSha: "b".repeat(40),
    partial: { revision: partial, files: [file("unfinished.ts")] },
    latest: [file("latest.ts")],
    allChanges: [file("accumulated.ts"), file("unfinished.ts")],
    checks: [
      {
        id: crypto.randomUUID(),
        turn: 1,
        sha: "a".repeat(40),
        current: false,
        revision: null,
        digest: null,
        operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 300 },
        result: {
          durationMs: null,
          warm: true,
          exitCode: null,
          failure: "uncertain",
          oomKilled: true,
          stdout: "",
          stderr: "",
          timing: {},
          truncated: true,
        },
      },
      {
        id: crypto.randomUUID(),
        turn: 1,
        sha: "a".repeat(40),
        current: true,
        revision: id,
        digest: "digest",
        operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 300 },
        result: {
          durationMs: null,
          warm: false,
          exitCode: null,
          failure: "setup",
          setupFailure: { reason: "package", dependency: "vitest" },
          stdout: "",
          stderr: "",
          timing: { restoreMs: 81, setupMs: 281 },
          truncated: false,
        },
      },
      {
        id,
        turn: 1,
        sha: "a".repeat(40),
        current: false,
        revision: null,
        digest: null,
        operation: { command: "node --test", cwd: ".", timeoutSeconds: 10 },
        result: {
          durationMs: 12,
          warm: true,
          services: ["redis"],
          changes: { saved: 1, unsaved: ["image.png"] },
          exitCode: 1,
          stdout: "",
          stderr: "failure",
          timing: {},
          truncated: false,
        },
      },
    ],
  };
  const first = changes([file("accumulated.ts")], { draft: state });
  const next = changes([file("resumed.ts")], {
    draft: {
      ...state,
      partial: null,
      allChanges: undefined,
      history: [{ ...revision, id: partial.id }, revision],
      current: { ...revision, id: partial.id },
    },
  });
  const draftAction = vi.fn().mockResolvedValue(next);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  open(done, {
    events: [{ ...saved(1), payload: { phase: "partial", revision: partial.id } }],
    taskChanges: async () => (draftAction.mock.calls.length ? next : first),
    draftAction,
  });
  await user.click(await row());
  await panel();
  expect(await screen.findByText(/Interrupted/)).toBeTruthy();
  // Nothing is pushed to that branch from here, so newer commits on it need no decision.
  expect(screen.queryByText(/Branch moved/)).toBeNull();
  expect((await panel()).textContent).not.toMatch(/checks|check history|stale|node --test/i);
  // One view: everything edited so far, unfinished work included.
  expect(screen.getAllByText("accumulated.ts").length).toBeGreaterThan(0);
  expect(screen.getAllByText("unfinished.ts").length).toBeGreaterThan(0);
  expect(screen.queryByText("latest.ts")).toBeNull();
  for (const name of ["All changes", "Last edit", "Partial", "Revision history"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Discard partial work" }));
  expect(draftAction).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Resume partial work" }));
  expect(draftAction).toHaveBeenCalledWith(
    running.id,
    expect.objectContaining({
      action: "resume",
      expectedRevision: id,
      expectedPartial: partial.id,
    }),
  );
  await waitFor(() => expect(screen.getAllByText("resumed.ts").length).toBeGreaterThan(0));
  expect(screen.queryByRole("button", { name: "Resume partial work" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Revision history" })).toBeNull();
  confirm.mockRestore();
});

it("remembers a manually opened panel only for that chat", async () => {
  const user = userEvent.setup();
  const first = open(running, { events: [saved(1)] });
  await user.click(await row());
  await panel();
  first.unmount();

  const other = { ...running, id: "another-chat" };
  const second = open(other, { events: [{ ...saved(1), taskId: other.id }] });
  await row();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  second.unmount();

  open(running, { events: [saved(1)] });
  await panel();
});

it("waits for a click after the first edit and then follows later saves", async () => {
  let emit!: (event: EventDto) => void;
  let save = new Promise<EventDto>((resolve) => (emit = resolve));
  let files = [file("src/a.ts")];
  const taskChanges = vi.fn(async () => changes(files));
  open(running, {
    taskChanges,
    async *streamEvents() {
      for (;;) {
        yield await save;
        save = new Promise((resolve) => (emit = resolve));
      }
    },
  });
  await screen.findByRole("textbox", { name: "Message the agents" });
  // Before the first edit there is nothing to read.
  expect(screen.queryByTitle("View changes")).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  expect(taskChanges).not.toHaveBeenCalled();

  const split = document.querySelector<HTMLElement>("[style*='--panel-width:']")!;
  const closedLayout = split.style.cssText;
  emit(saved(1));
  await row();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  expect(split.style.cssText).toBe(closedLayout);
  await userEvent.setup().click(await row());
  const region = await panel();
  expect(await within(region).findByText("new src/a.ts")).toBeDefined();

  files = [file("src/a.ts"), file("src/late.ts")];
  emit(saved(2));
  expect(await within(region).findByText("new src/late.ts")).toBeDefined();
});

it("stays closed once someone closes it, also after a reload", async () => {
  const user = userEvent.setup();
  const page = open(running, { events: [saved(1)] });
  await user.click(await row());
  await panel();
  await user.click(hide());
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show panel" }));

  page.unmount();
  open(running, { events: [saved(1)] });
  await row();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  await user.click(await row());
  await panel();
});

it.each([
  ["on a narrow screen", running, false],
  ["for a finished chat", done, true],
])("does not open by itself %s", async (_, task, wide) => {
  open(task, { events: [saved(1)], wide });
  if (!wide)
    await userEvent.setup().click(await screen.findByRole("button", { name: "Chat details" }));
  await row();
  screen.getByRole("button", { name: "Show panel" });
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull();
});

it("fills the window and comes back with Escape", async () => {
  const user = userEvent.setup();
  open(running, { events: [saved(1)] });
  await user.click(await row());
  const region = within(await panel());
  const conversation = screen.getByText("Update docs", { selector: "p" }).closest("[inert]");
  expect(conversation).toBeNull();
  await user.click(screen.getByRole("button", { name: "Maximize panel" }));
  // The conversation behind it is out of reach until it is back.
  expect(screen.getByText("Update docs", { selector: "p" }).closest("[inert]")).not.toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByText("Update docs", { selector: "p" }).closest("[inert]")).toBeNull();
  screen.getByRole("button", { name: "Maximize panel" });

  // Someone writing a message keeps the panel. Elsewhere, Escape closes it.
  await user.click(screen.getByRole("textbox", { name: "Message the agents" }));
  await user.keyboard("{Escape}");
  await panel();
  await user.click(region.getByRole("heading", { name: "Changes" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull());
});

it("lists the files in a sidebar, jumps to files and says what they are compared with", async () => {
  const user = userEvent.setup();
  open(oldTask(), {
    taskChanges: async () =>
      changes(
        [
          file("src/a.ts"),
          file("src/big.ts", { additions: 900 }),
          file("logo.png", { binary: true, additions: 0, deletions: 0, diff: "" }),
          file("huge.ts", { diff: null }),
        ],
        { branch: "codi-boxes/fix", draft: undefined },
      ),
  });
  await user.click(await screen.findByRole("button", { name: /^Changes/ }));
  const region = within(await panel());
  await region.findByText("codi-boxes/fix");
  region.getByText("main");
  region.getByText("@ abcdef0");
  region.getByText(/Binary file/);
  region.getByText(/too long to show/);

  // The header is one line, and the side panel's own tab names it.
  expect(region.getByRole("heading", { name: "Changes" }).className).toContain("sr-only");
  expect(region.getByText("main").compareDocumentPosition(region.getByText("codi-boxes/fix"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );

  // The diffs have the panel to themselves until the files are asked for.
  expect(region.queryByRole("navigation", { name: "Changed files" })).toBeNull();
  await user.click(region.getByRole("button", { name: "File explorer" }));
  expect(region.queryByRole("searchbox")).toBeNull();

  // Long ones start folded. Choosing one in the explorer unfolds it.
  expect(region.queryByText("new src/big.ts")).toBeNull();
  const explorer = within(region.getByRole("navigation", { name: "Changed files" }));
  const section = region.getByRole("region", { name: "src/big.ts" });
  section.getBoundingClientRect = () => new DOMRect(0, 300, 0, 0);
  await user.click(explorer.getByRole("button", { name: /big\.ts/ }));
  region.getByText("new src/big.ts");
  expect(section.parentElement!.scrollTop).toBe(300);

  await user.click(explorer.getByRole("button", { name: "src" }));
  expect(explorer.queryByRole("button", { name: /big\.ts/ })).toBeNull();
  await user.click(explorer.getByRole("button", { name: "src" }));
  explorer.getByRole("button", { name: /big\.ts/ });

  await user.click(region.getByRole("button", { name: "File explorer" }));
  expect(region.queryByRole("navigation")).toBeNull();
});

it("leaves a phone to the diffs until the files are asked for", async () => {
  const user = userEvent.setup();
  open(done, { events: [saved(1)], wide: false });
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  await user.click(await row());
  const region = within(await panel());
  await region.findByText("new src/a.ts");
  expect(region.queryByRole("navigation", { name: "Changed files" })).toBeNull();
  await user.click(region.getByRole("button", { name: "File explorer" }));
  region.getByRole("navigation", { name: "Changed files" });
});

it("ends a finished conversation with the files it edited, each opening its diff", async () => {
  const user = userEvent.setup();
  const files = Array.from({ length: 9 }, (_, index) => file(`src/f${index}.ts`));
  files[8] = file("src/f8.ts", { additions: 900, deletions: 0 });
  open(done, {
    events: [saved(1)],
    taskChanges: async () => changes(files),
  });
  const card = within(await screen.findByRole("region", { name: "Changed 9 files" }));
  expect(card.queryByRole("button", { name: /f8\.ts/ })).toBeNull();
  await user.click(card.getByRole("button", { name: "Show 6 more" }));

  // It is long enough to start folded, but someone asked for it.
  await user.click(card.getByRole("button", { name: /f8\.ts/ }));
  const region = within(await panel());
  await region.findByText("new src/f8.ts");
  await user.click(hide());
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull());
  await user.click(card.getByRole("button", { name: /View changes$/ }));
  await panel();
});

it("waits for the chat to stop before listing its files", async () => {
  open(running, { events: [saved(1)] });
  await userEvent.setup().click(await row());
  await within(await panel()).findByText("new src/a.ts");
  expect(screen.queryByRole("region", { name: /^Changed/ })).toBeNull();
});

it("offers nothing for an old task that changed no files", async () => {
  const user = userEvent.setup();
  open(oldTask(), { taskChanges: async () => changes([], { draft: undefined }) });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  const side = within(await screen.findByRole("region", { name: "Side panel" }));
  await user.click(side.getByRole("button", { name: "Changes" }));
  await within(await panel()).findByText("No changes.");
  // They were read, and add neither a list of files nor a row to the details.
  expect(screen.queryByRole("region", { name: /^Changed/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Chat details" })).toBeNull();
});

it("says why the changes could not be read", async () => {
  const user = userEvent.setup();
  open(done, {
    events: [saved(1)],
    taskChanges: async () => Promise.reject(new ApiError(500, "internal", "Could not read it.")),
  });
  await user.click(await screen.findByRole("button", { name: "Changes" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not read it.");
});

it("renders large diffs a screenful at a time as the reader scrolls", async () => {
  const observe = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private callback: (entries: { target: Element; isIntersecting: boolean }[]) => void,
      ) {}
      observe(target: Element) {
        observe.set(target, (isIntersecting) => this.callback([{ target, isIntersecting }]));
      }
      disconnect() {}
    },
  );
  const files = Array.from({ length: 10 }, (_, i) =>
    file(`file${i}.ts`, {
      additions: 200,
      deletions: 0,
      diff: ["@@ -0,0 +1,200 @@", ...Array.from({ length: 200 }, (_, j) => `+row ${i}/${j}`)].join(
        "\n",
      ),
    }),
  );
  open(running, { events: [saved(1)], taskChanges: async () => changes(files) });
  await userEvent.setup().click(await row());
  const region = await panel();
  await within(region).findByRole("region", { name: "file9.ts" });
  expect(region.querySelectorAll("[data-line]").length).toBeLessThan(200);
  const chunks = [...observe.values()];
  act(() => chunks[0]!(true));
  within(region).getByText("row 0/0");
  act(() => {
    chunks[0]!(false);
    chunks.at(-1)!(true);
  });
  expect(within(region).queryByText("row 0/0")).toBeNull();
  within(region).getByText("row 9/199");
  within(region).getByText("200");
});

it("opens the panel on what it can show, and keeps the pick as a tab", async () => {
  const user = userEvent.setup();
  open(running, { events: [saved(1)] });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  const side = within(await screen.findByRole("region", { name: "Side panel" }));
  // With nothing picked yet, it is a new tab.
  expect(side.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();

  await user.click(side.getByRole("button", { name: "Changes" }));
  await panel();
  expect(side.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");

  // Another can be opened beside it, as a new tab that lists the tools.
  await user.click(side.getByRole("button", { name: "New tab" }));
  expect(side.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe("true");
  expect(side.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("false");
  side.getByRole("heading", { name: "Tools" });
  expect(side.queryByRole("button", { name: "New tab" })).toBeNull();
  await user.click(side.getByRole("button", { name: "Close new tab" }));
  expect(side.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");
  await panel();

  // Closing the last tab dismisses the panel and clears the selection. Its content stays
  // while the panel slides away, rather than flashing the empty new tab.
  await user.click(side.getByRole("button", { name: "Close Changes tab" }));
  expect(screen.getByRole("complementary", { name: "Changes", hidden: true })).toBeDefined();
  expect(screen.queryByRole("tab", { name: "New tab", hidden: true })).toBeNull();
  await waitFor(() => expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull());
  await user.click(screen.getByRole("button", { name: "Show panel" }));
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  const reopened = within(await screen.findByRole("region", { name: "Side panel" }));
  expect(reopened.getByRole("tab", { name: "New tab" })).toBeDefined();
  expect(reopened.queryByRole("button", { name: "New tab" })).toBeNull();

  // Closing the new tab puts the panel away.
  await user.click(reopened.getByRole("button", { name: "Close new tab" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull());
  expect(screen.getByRole("button", { name: "Show panel" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
});
