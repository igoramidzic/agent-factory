// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/timeline";
import { renderPage } from "./render";

let seq = 0;
const event = (payload: EventDto["payload"]): EventDto => ({
  ...{ seq: ++seq, taskId: "chat", type: "agent.tool", createdAt: "2026-12-26T12:00:00Z" },
  payload: { role: "author", messageId: "m", ...payload },
});
const repository = "github/team/api";
/** A call and, unless it is still running, how it ended. */
function call(tool: string, detail: object, end?: object): EventDto[] {
  const base = { tool, toolCallId: "read-" + seq, summary: "Search code", detail };
  return [
    event({ ...base, phase: "started" }),
    ...(end ? [event({ ...base, phase: "finished", durationMs: 1, isError: false, ...end })] : []),
  ];
}
const show = (events: EventDto[], live = false) =>
  renderPage(<Timeline items={buildTimeline(events)} live={live} />);
const steps = () =>
  within(screen.getByRole("list", { name: "Steps" }))
    .getAllByRole("listitem")
    .map((step) => step.textContent);

it("says what each search looked for, and opens to what it found", async () => {
  const user = userEvent.setup();
  show([
    ...call("search_code", { repository, query: "webhook" }, { output: "src/a.ts:3 webhook()" }),
    ...call("search_code", { repository, query: "syncItem", path: "src" }, { output: "None" }),
    ...call("read_file", { repository, path: "src/a.ts", startLine: 1, endLine: 9 }, {}),
  ]);
  await user.click(screen.getByRole("button", { name: "Searched code 2 times and read a.ts" }));
  expect(steps()).toEqual([
    "Searched code for webhook",
    "Searched code for syncItem in src",
    "Read src/a.ts lines 1–9",
  ]);
  expect(screen.queryByLabelText("Output")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Searched code for webhook" }));
  expect(screen.getByLabelText("Output").textContent).toBe("src/a.ts:3 webhook()");
  screen.getByText("search_code");
  screen.getByText(repository);
});

it("says why a step failed only once it is opened", async () => {
  const error = "That file does not exist.";
  show([
    ...call("read_file", { path: "gone.ts" }, { isError: true, error }),
    ...call("list_files", {}, { output: "src/" }),
  ]);
  await userEvent.click(screen.getByRole("button", { name: /^Read gone.ts and listed/ }));
  expect(screen.queryByText(error)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Read gone.ts" }));
  screen.getByText(error);
});

it("opens the only step of a run with it", async () => {
  show(call("search_code", { query: "webhook" }, { output: "src/a.ts:3 webhook()" }));
  await userEvent.click(screen.getByRole("button", { name: "Searched for “webhook”" }));
  screen.getByLabelText("Output");
});

it("says what a running search looks for", () => {
  show(call("search_code", { query: "webhook" }), true);
  expect(screen.getByRole("status").textContent).toBe("Searching for “webhook”");
});

it("names the repository of each step where a run reads several", async () => {
  show([
    ...call("read_file", { path: "a.ts" }, {}),
    ...call("read_file", { path: "b.ts", repository }, {}),
  ]);
  await userEvent.click(screen.getByRole("button", { name: "Read 2 files" }));
  expect(steps()).toEqual(["Read a.ts", "Read b.ts · api"]);
});

it("leaves steps of older chats without anything to open as plain lines", async () => {
  const older = (id: string) =>
    ["started", "finished"].map((phase) =>
      event({ tool: "search_code", toolCallId: id, summary: "x/api · Search code", phase }),
    );
  show([...older("1"), ...older("2")]);
  await userEvent.click(screen.getByRole("button", { name: "Searched code 2 times" }));
  expect(steps()).toEqual(["Searched code", "Searched code"]);
  expect(screen.getAllByRole("button")).toHaveLength(1);
});
