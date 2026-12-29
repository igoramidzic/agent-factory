// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { CitedAnswer, OpenSource } from "../src/components/source-preview";
import { SLIDE_MS } from "../src/components/task-split";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

it("opens a cited file once, highlights only the cited passages and handles unavailable sources", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ workflow: "conversation", status: "completed" });
  const event = { taskId: task.id, createdAt: task.createdAt };
  const citation = { path: "AGENTS.md", sha: "c1b3c83f".repeat(5), startLine: 2, endLine: 3 };
  const taskSource = vi.fn(async (_id: string, _seq: number, index: number) => {
    if (index) throw new Error("unavailable");
    return { lines: ["Before", "First", "Second", "Gap", "Third"] };
  });
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    client: {
      getTask: async () => task,
      taskSource,
      listEvents: async () => ({
        events: [
          {
            ...event,
            seq: 1,
            type: "agent.tool",
            payload: { role: "author", messageId: "m", tool: "read_file", summary: "Read first" },
          },
          {
            ...event,
            seq: 2,
            type: "agent.message",
            payload: { role: "author", messageId: "m", text: "Answer" },
          },
          {
            ...event,
            seq: 3,
            type: "agent.tool",
            payload: {
              role: "author",
              messageId: "m",
              tool: "search_code",
              summary: "Search later",
            },
          },
          {
            ...event,
            seq: 4,
            createdAt: new Date(Date.parse(task.createdAt) + 12000).toISOString(),
            type: "task.completed",
            payload: {
              messageId: "m",
              summary: [
                "History (`AGENTS.md:2`, `AGENTS.md:5`).",
                "Read `AGENTS.md:5` and **AGENTS.md:2-3**.",
                "Compare DEV/lib//AGENTS.md:2 with [instructions](./AGENTS.md#L5).",
                "[External](https://example.com/AGENTS.md) and AGENTS.md:99.",
                "```sh\ncat AGENTS.md\n# Example (`AGENTS.md:2`)\n```",
                "Files inspected\n- `AGENTS.md:2-3`",
              ].join("\n\n"),
              turn: 1,
              usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
              citations: [
                citation,
                { ...citation, startLine: 5, endLine: 5 },
                { ...citation, repository: "DEV/lib" },
              ],
            },
          },
        ],
      }),
      async *streamEvents() {
        yield* [];
      },
    },
  });
  const work = await screen.findByRole("button", {
    name: "Worked for 12s",
    expanded: false,
  });
  expect(screen.queryByText("Files inspected")).toBeNull();
  expect(screen.getByText("History.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "AGENTS.md" })).toBeNull();
  await user.click(work);
  const tools = screen.getByRole("button", {
    name: "Read first and searched code",
    expanded: false,
  });
  expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
  await user.click(tools);
  const steps = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
  expect(steps.map((step) => step.textContent)).toEqual([
    "Read first",
    "Searched code for Search later",
  ]);
  await user.click(screen.getByRole("button", { name: /^\d+ sources?$/ }));
  const open = await screen.findByRole("button", { name: "AGENTS.md" });
  expect(taskSource).not.toHaveBeenCalled();
  expect(screen.queryByText(/c1b3c83f|Lines 2/)).toBeNull();
  expect(screen.getByRole("link", { name: "External" }).getAttribute("href")).toBe(
    "https://example.com/AGENTS.md",
  );
  expect(screen.getByText(/cat AGENTS.md/).textContent).toContain("# Example (`AGENTS.md:2`)");
  expect(screen.getByText(/cat AGENTS.md/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "AGENTS.md:99" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "AGENTS.md:5" }));
  await screen.findByText("Passage 2 of 2");
  expect(screen.getByText("Third").getAttribute("aria-current")).toBe("true");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "AGENTS.md:2-3" }));
  await screen.findByText("Passage 1 of 2");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "instructions" }));
  await screen.findByText("Passage 2 of 2");
  await user.keyboard("{Escape}");
  await user.click(open);
  expect(await screen.findByRole("tab", { name: "AGENTS.md" })).toBeDefined();
  await screen.findByText("Before");
  expect(taskSource).toHaveBeenCalledWith(task.id, 4, 0);
  expect(screen.getAllByRole("mark").map((el) => el.textContent)).toEqual([
    "First\nSecond",
    "Third",
  ]);
  await user.click(screen.getByRole("button", { name: "Next passage" }));
  expect(screen.getByText("Passage 2 of 2")).toBeDefined();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "DEV/lib · AGENTS.md" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "DEV/lib//AGENTS.md:2" }));
  expect(await screen.findByText("This source is unavailable.")).toBeDefined();
  expect(screen.queryByText("Before")).toBeNull();
});

it("keeps a source opened while the last one slides away", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ workflow: "conversation", status: "completed" });
  const citation = { sha: "a".repeat(40), startLine: 1, endLine: 1 };
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    client: {
      getTask: async () => task,
      taskSource: async (_id, _seq, index) => ({ lines: [index ? "Second file" : "First file"] }),
      listEvents: async () => ({
        events: [
          {
            taskId: task.id,
            createdAt: task.createdAt,
            seq: 1,
            type: "task.completed",
            payload: {
              messageId: "m",
              summary: "Read `one.md:1` and `two.md:1`.",
              turn: 1,
              usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
              citations: [
                { ...citation, path: "one.md" },
                { ...citation, path: "two.md" },
              ],
            },
          },
        ],
      }),
      async *streamEvents() {
        yield* [];
      },
    },
  });
  await user.click(await screen.findByRole("button", { name: "one.md:1" }));
  await screen.findByText("First file");
  await user.click(screen.getByRole("button", { name: "Close one.md tab" }));
  await user.click(screen.getByRole("button", { name: "two.md:1" }));
  await screen.findByText("Second file");
  await new Promise((resolve) => setTimeout(resolve, SLIDE_MS + 50));
  expect(screen.getByText("Second file")).toBeDefined();
});

it("keeps a link in place when the answer around it renders again", () => {
  const citations = [{ path: "one.md", sha: "a".repeat(40), startLine: 1, endLine: 1 }];
  const opened = vi.fn<(path: string) => void>();
  // The page hands down a new handler each time.
  const answer = () => (
    <OpenSource value={(source) => opened(source.path)}>
      <CitedAnswer text="Read `one.md:1`." seq={1} citations={citations} />
    </OpenSource>
  );
  const { rerender } = render(answer());
  const link = screen.getByRole("button", { name: "one.md:1" });
  rerender(answer());
  expect(screen.getByRole("button", { name: "one.md:1" })).toBe(link);
  fireEvent.click(link);
  expect(opened).toHaveBeenCalledExactlyOnceWith("one.md");
});

it("links unique filenames but leaves ambiguous, uncited and partial matches alone", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const citations = ["src/index.ts", "test/index.ts", "src/config.ts"].map((path) => ({
    path,
    sha: "a".repeat(40),
    startLine: 1,
    endLine: 5,
  }));
  renderPage(
    <OpenSource value={open}>
      <CitedAnswer
        seq={9}
        citations={citations}
        text="See index.ts, src/index.ts:2, config.ts and other/config.ts. Skip config.ts.bak, config.ts:4-8 and missing.ts."
      />
    </OpenSource>,
  );
  expect(screen.getAllByRole("button").map((btn) => btn.textContent)).toEqual([
    "src/index.ts:2",
    "config.ts",
  ]);
  const config = screen.getByRole("button", { name: "config.ts" });
  config.focus();
  await user.keyboard("{Enter}");
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ seq: 9, index: 2, path: "src/config.ts" }),
  );
});

it("opens a file by the folder of its repository, in a chat with several", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const at = (folder: string, path: string) => ({
    folder,
    repository: "DEV/" + folder,
    path,
    sha: "a".repeat(40),
    startLine: 1,
    endLine: 3,
  });
  const citations = [
    at("api", "src/port.ts"),
    at("web", "src/port.ts"),
    at("web", "app.ts"),
    // One that it found, which is no folder of the chat.
    { ...at("", "src/port.ts"), folder: undefined, repository: "DEV/lib" },
  ];
  render(
    <OpenSource value={open}>
      <CitedAnswer
        seq={4}
        citations={citations}
        text="See `api/src/port.ts:2`, web/src/port.ts, app.ts:1, port.ts and DEV/lib//src/port.ts:3."
      />
    </OpenSource>,
  );
  const links = screen.getAllByRole("button").map((link) => link.textContent);
  expect(links).toEqual([
    "api/src/port.ts:2",
    "web/src/port.ts",
    "app.ts:1",
    "DEV/lib//src/port.ts:3",
  ]);
  await user.click(screen.getByRole("button", { name: "web/src/port.ts" }));
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ index: 1, label: "DEV/web · src/port.ts" }),
  );
});
