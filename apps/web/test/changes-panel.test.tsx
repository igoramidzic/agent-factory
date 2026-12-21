// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, FileDiff, TaskChanges, TaskDetailDto } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const running = taskDetail({ status: "running", finishedAt: null });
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
const changes = (files: FileDiff[], overrides: Partial<TaskChanges> = {}): TaskChanges => ({
  baseBranch: "main",
  baseSha: "abcdef0123",
  branch: null,
  files,
  ...overrides,
});
const saved = (seq: number, files = 1): EventDto => ({
  taskId: running.id,
  seq,
  type: "task.log",
  createdAt: running.createdAt,
  payload: { kind: "changes", files, additions: files, deletions: files },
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
const toggle = () => screen.findByRole("button", { name: /^Changes/ });
const hide = () => screen.getByRole("button", { name: "Hide panel" });

it("reviews saved, latest and interrupted work and confirms a revision-fenced recovery", async () => {
  const user = userEvent.setup();
  const id = crypto.randomUUID();
  const current = {
    id,
    turn: 1,
    action: "edit",
    digest: "digest",
    createdAt: running.createdAt,
    completedAt: running.createdAt,
    parent: null,
  };
  const partial = { ...current, id: crypto.randomUUID(), completedAt: null, parent: id };
  const state = {
    id: running.id,
    base: { provider: "git" as const, ref: "main", sha: "a".repeat(40) },
    headSha: "b".repeat(40),
    current,
    history: [current],
    partial: { revision: partial, files: [file("unfinished.ts")] },
    latest: [file("latest.ts")],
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
          failure: "uncertain" as const,
          oomKilled: true as const,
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
          failure: "setup" as const,
          setupFailure: { reason: "package" as const, dependency: "vitest" },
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
          services: ["redis" as const],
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
      history: [{ ...current, id: partial.id }, current],
      current: { ...current, id: partial.id },
    },
  });
  const draftAction = vi.fn().mockResolvedValue(next);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  open(
    { ...running, status: "completed", workflow: "conversation" },
    {
      events: [{ ...saved(1), type: "draft", payload: { phase: "partial", revision: partial.id } }],
      taskChanges: async () => (draftAction.mock.calls.length ? next : first),
      draftAction,
    },
  );
  // Wait for the draft to load before opening its check history. The details
  // button changes while the initial request is in flight.
  await user.click(await screen.findByRole("button", { name: /Review partial work/ }));
  await panel();
  expect(await screen.findByText(/Branch moved/)).toBeTruthy();
  await user.click(screen.getByText("Check history (3)"));
  await user.click(screen.getByText(/Stale · Out of memory/));
  expect(screen.getByText(/fewer workers/)).toBeTruthy();
  await user.click(screen.getByText(/Current · Tests did not run/));
  expect(screen.getByText(/Dependencies for vitest could not be installed/)).toBeTruthy();
  expect(screen.getByText("Restore 81ms · Setup 281ms")).toBeTruthy();
  await user.click(screen.getByText(/Stale · Exit 1/));
  expect(screen.getByText(/Started Redis/)).toBeTruthy();
  await user.click(screen.getByText("Changes not saved to the draft"));
  expect(screen.getByText("image.png")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Last edit" }));
  expect(screen.getAllByText("latest.ts").length).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: "Partial" }));
  expect(screen.getAllByText("unfinished.ts").length).toBeGreaterThan(0);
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
  await user.click(await screen.findByText("Revision history (2)"));
  await user.selectOptions(screen.getByRole("combobox", { name: "Earlier revision" }), id);
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(draftAction).toHaveBeenLastCalledWith(
    running.id,
    expect.objectContaining({ action: "restore", expectedRevision: partial.id, target: id }),
  );
  confirm.mockRestore();
});
it("remembers a manually opened panel only for that task", async () => {
  const user = userEvent.setup();
  const first = open(running, { events: [saved(1)] });
  await user.click(await toggle());
  await panel();
  first.unmount();

  const other = { ...running, id: "another-task" };
  const second = open(other, { events: [{ ...saved(1), taskId: other.id }] });
  await toggle();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  second.unmount();

  open(running, { events: [saved(1)] });
  await panel();
});

it("waits for a click after the first edit and then follows later saves", async () => {
  let emit!: (event: EventDto) => void;
  const queue: Promise<EventDto>[] = [0, 1].map(() => undefined as unknown as Promise<EventDto>);
  const next = () => new Promise<EventDto>((resolve) => (emit = resolve));
  queue[0] = next();
  const taskChanges = vi
    .fn<AgentFactoryClient["taskChanges"]>()
    .mockResolvedValueOnce(changes([]))
    .mockResolvedValueOnce(changes([file("src/a.ts")]))
    .mockResolvedValue(changes([file("src/a.ts"), file("src/late.ts")]));
  open(running, {
    taskChanges,
    async *streamEvents() {
      yield await queue[0]!;
      yield await next();
    },
  });
  await waitFor(() => expect(taskChanges).toHaveBeenCalledOnce());
  await screen.findByRole("textbox", { name: "Message the agents" });
  expect(screen.queryByRole("button", { name: /^Changes/ })).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();

  const split = document.querySelector<HTMLElement>("[style*='--panel-width:']")!;
  const closedLayout = split.style.cssText;
  emit(saved(1));
  await toggle();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  expect(split.style.cssText).toBe(closedLayout);
  await userEvent.setup().click(await toggle());
  const region = await panel();
  expect(await within(region).findByText("new src/a.ts")).toBeDefined();
  await panel();

  emit(saved(2, 2));
  expect(await within(region).findByText("new src/late.ts")).toBeDefined();
});

it("stays closed once someone closes it, also after a reload", async () => {
  const user = userEvent.setup();
  const page = open(running, { events: [saved(1)] });
  await user.click(await toggle());
  await panel();
  await user.click(hide());
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show panel" }));

  page.unmount();
  open(running, { events: [saved(1)] });
  await toggle();
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  await user.click(await toggle());
  await panel();
});

it.each([
  ["on a narrow screen", running, false],
  ["for a finished task", taskDetail({ status: "completed" }), true],
])("does not open by itself %s", async (_, task, wide) => {
  open(task, { events: [saved(1)], wide });
  await screen.findByRole("button", { name: "Show panel" });
  if (wide) await screen.findByText("+1");
  expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull();
});

it("fills the window and comes back with Escape", async () => {
  const user = userEvent.setup();
  open(running, { events: [saved(1)] });
  await user.click(await toggle());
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

it("opens the explorer on request, jumps to files and says what they are compared with", async () => {
  const user = userEvent.setup();
  open(taskDetail({ status: "completed" }), {
    taskChanges: async () =>
      changes(
        [
          file("src/a.ts"),
          file("src/big.ts", { additions: 900 }),
          file("logo.png", { binary: true, additions: 0, deletions: 0, diff: "" }),
          file("huge.ts", { diff: null }),
        ],
        { branch: "codi-boxes/fix" },
      ),
  });
  await user.click(await toggle());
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

  // The explorer waits to be asked for, and has no search.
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

it("ends a finished conversation with the files it edited, each opening its diff", async () => {
  const user = userEvent.setup();
  const files = Array.from({ length: 9 }, (_, index) => file(`src/f${index}.ts`));
  files[8] = file("src/f8.ts", { additions: 900, deletions: 0 });
  open(taskDetail({ status: "completed" }), {
    events: [saved(1, 9)],
    taskChanges: async () => changes(files),
  });
  const card = within(await screen.findByRole("region", { name: "Edited 9 files" }));
  expect(card.queryByRole("button", { name: /f8\.ts/ })).toBeNull();
  await user.click(card.getByRole("button", { name: "Show 3 more files" }));

  // It is long enough to start folded, but someone asked for it.
  await user.click(card.getByRole("button", { name: /f8\.ts/ }));
  const region = within(await panel());
  await region.findByText("new src/f8.ts");
  await user.click(hide());
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Changes" })).toBeNull());
  await user.click(card.getByRole("button", { name: /^View changes/ }));
  await panel();
});

it("waits for the task to stop before listing its files", async () => {
  open(running, { events: [saved(1)] });
  await userEvent.setup().click(await toggle());
  await within(await panel()).findByText("new src/a.ts");
  expect(screen.queryByRole("region", { name: /^Edited/ })).toBeNull();
});

it.each([
  ["that never changed a file", [], []],
  ["whose edits were all undone", [saved(1), saved(2, 0)], []],
])("offers nothing for a task %s", async (_, events, files) => {
  open(running, { events, taskChanges: async () => changes(files) });
  await screen.findByRole("textbox", { name: "Message the agents" });
  const details = within(screen.getByRole("complementary", { name: "Chat details" }));
  await waitFor(() => expect(details.queryByRole("button", { name: /^Changes/ })).toBeNull());
  expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull();
});

it("says why the changes could not be read", async () => {
  const user = userEvent.setup();
  open(taskDetail({ status: "completed" }), {
    events: [saved(1)],
    taskChanges: async () => Promise.reject(new ApiError(500, "internal", "Could not read it.")),
  });
  await user.click(await toggle());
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
  open(running, { taskChanges: async () => changes(files) });
  await userEvent.setup().click(await toggle());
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
