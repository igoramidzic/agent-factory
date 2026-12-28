// @vitest-environment jsdom
import type { EventDto, FileDiff, TaskChanges, TaskDetailDto } from "@af/core/api-contract";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditedFiles } from "../src/components/edited-files";
import { RevealGrew } from "../src/components/reveal";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const done = taskDetail({ status: "completed", workflow: "conversation" });
const revision = crypto.randomUUID();
const file = (path: string): FileDiff => ({
  ...{ path, oldPath: null, status: "modified", binary: false },
  ...{ additions: 1, deletions: 0, diff: null },
});
const changes = (...paths: string[]): TaskChanges => ({
  baseBranch: "main",
  baseSha: "a".repeat(40),
  branch: null,
  files: paths.map(file),
});
const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  ...{ taskId: done.id, seq, type, payload },
  createdAt: done.createdAt,
});
const draft = (seq: number, phase = "saved") => event(seq, "draft", { phase, revision });
const status = (seq: number, now: string) => event(seq, "task.status", { status: now });
const asked = (seq: number, text: string) => event(seq, "user.message", { text });
const answered = (seq: number, turn: number, summary: string) =>
  event(seq, "task.completed", {
    ...{ turn, messageId: "m" + turn, summary },
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
  });
/** One turn that changed files. */
const first = [draft(1), answered(2, 1, "Changed the theme.")];

let lessMotion: boolean;
beforeEach(() => {
  lessMotion = true;
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width") || (lessMotion && media.includes("reduced-motion")),
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A chat whose task, files and events go on while it is open. */
function open(status: TaskDetailDto["status"], events: EventDto[], files: TaskChanges) {
  let task: TaskDetailDto = { ...done, status };
  let summary = files;
  const waiting: EventDto[] = [];
  let wake = () => {};
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${done.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        for (;;) {
          while (waiting.length) yield waiting.shift()!;
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
      taskChanges: async () => summary,
      taskChangesSummary: async () => summary,
    },
  });
  return (next: TaskDetailDto["status"], more: EventDto[], changed = summary) =>
    act(async () => {
      task = { ...done, status: next };
      summary = changed;
      waiting.push(...more);
      wake();
    });
}
const card = (files = 1) =>
  screen.findByRole("region", { name: `Changed ${files} ${files === 1 ? "file" : "files"}` });
const follows = (before: Element, after: Element) =>
  expect(before.compareDocumentPosition(after)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

it("keeps the changed files under their answer when the chat goes on", async () => {
  const go = open("completed", first, changes("theme.ts"));
  const files = await card();
  follows(screen.getByText("Changed the theme."), files);

  await go("queued", [status(3, "queued")]);
  await screen.findByRole("button", { name: "Stop task" });
  expect(files.isConnected).toBe(true);
  await go("running", [asked(4, "What is this repository?")]);
  follows(files, await screen.findByText("What is this repository?"));
  expect(files.isConnected).toBe(true);

  // An answer that changed nothing leaves them where they are.
  await go("completed", [answered(5, 2, "An agent factory.")]);
  follows(files, await screen.findByText("An agent factory."));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop task" })).toBeNull());
  expect(files.isConnected).toBe(true);
  expect(screen.getAllByRole("region", { name: /^Changed/ })).toEqual([files]);
});

it("moves them under the next answer that changes files, once that is given", async () => {
  const go = open("completed", first, changes("theme.ts"));
  await card();
  await go("running", [status(3, "running"), asked(4, "Test it"), draft(5, "checkpoint")]);
  follows(await card(), await screen.findByText("Test it"));
  await screen.findByRole("button", { name: "Stop task" });
  await go("running", [draft(6)], changes("theme.ts", "theme.test.ts"));
  follows(await card(2), screen.getByText("Test it"));

  await go("completed", [answered(7, 2, "Added a test.")]);
  const answer = await screen.findByText("Added a test.");
  await waitFor(async () => follows(answer, await card(2)));
  expect(screen.getAllByRole("region", { name: /^Changed/ })).toHaveLength(1);
});

it("lists work that was resumed after a stop under that stop", async () => {
  const stopped = [asked(3, "Go on"), draft(4, "partial"), event(5, "task.cancelled", {})];
  const resumed = [...first, ...stopped, draft(6, "restored")];
  open("running", [...resumed, asked(7, "And now?")], changes("theme.ts"));
  const files = await card();
  follows(screen.getByText("cancelled"), files);
  follows(files, screen.getByText("And now?"));
});

it("grows in line by line when it arrives, and is just there when the chat opens", async () => {
  lessMotion = false;
  const growing = (element: HTMLElement) =>
    [...element.querySelectorAll<HTMLElement>("h2, li")].map((line) => line.style.animationDelay);
  const go = open("completed", first, changes("theme.ts"));
  expect(growing(await card())).toEqual(["", ""]);

  await go("running", [status(3, "running"), asked(4, "Test it")]);
  await go("completed", [draft(5), answered(6, 2, "Done.")], changes("theme.ts", "theme.test.ts"));
  await waitFor(async () => follows(screen.getByText("Done."), await card(2)), { timeout: 3000 });
  expect(growing(await card(2))).toEqual(["220ms", "440ms", "660ms"]);
  within(await card(2)).getByRole("button", { name: /theme\.test\.ts/ });
});

it("keeps the end of the chat in view for files that come in, not for those someone asks for", () => {
  lessMotion = false;
  vi.useFakeTimers();
  const grew = vi.fn();
  const files = Array.from({ length: 30 }, (_, n) => file(`src/${n}.ts`));
  render(
    <RevealGrew value={grew}>
      <EditedFiles files={files} arriving onOpen={() => {}} />
    </RevealGrew>,
  );
  vi.advanceTimersByTime(10_000);
  expect(grew).toHaveBeenCalled();
  grew.mockClear();
  const listed = screen.getAllByRole("listitem").length;
  fireEvent.click(screen.getByRole("button", { name: /^Show \d+ more$/ }));
  expect(screen.getAllByRole("listitem").length).toBeGreaterThan(listed);
  vi.advanceTimersByTime(10_000);
  expect(grew).not.toHaveBeenCalled();
});
