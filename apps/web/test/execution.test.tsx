// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { TaskView } from "../src/components/task-view";
import { taskDetail } from "./task-detail";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/timeline";
import { renderPage } from "./render";

const sha = "a".repeat(40);
const id = {
  executionId: crypto.randomUUID(),
  toolCallId: "call",
  turn: 1,
  messageId: "answer-1",
  revision: { provider: "git", sha, ref: "main" },
};
function events(...steps: Record<string, unknown>[]): EventDto[] {
  return [
    {
      phase: "requested",
      operation: { command: "pnpm test", cwd: "apps/api", timeoutSeconds: 30 },
      requestedMs: 5,
      headSha: "b".repeat(40),
    },
    ...steps,
  ].map((payload, i) => ({
    type: "execution",
    taskId: "t",
    seq: i + 1,
    createdAt: new Date().toISOString(),
    payload: { ...id, ...payload },
  }));
}
const output = { phase: "output", stream: "stderr", text: "<img src=x> assertion failed" };
const result = {
  durationMs: 1356,
  exitCode: 1,
  stdout: "",
  stderr: output.text,
  warm: true,
  truncated: false,
  timing: {},
  actualSha: sha,
};
it("replays one keyboard-accessible command, preserving output as inert text and the nonzero exit", async () => {
  const user = userEvent.setup();
  const log = events(
    { phase: "queued" },
    { phase: "running", actualSha: sha },
    output,
    { phase: "completed", result },
    { phase: "released" },
    { phase: "continuing" },
  );
  renderPage(<Timeline items={buildTimeline(log)} />);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ran a command" }));
  await user.keyboard("{Enter}");
  const button = screen.getByRole("button", { name: /pnpm test/ });
  expect(button.textContent).toContain("Exit 1");
  await user.tab();
  expect(document.activeElement).toBe(button);
  // The only step of a run is open with it, and can be closed.
  await user.keyboard("{Enter}");
  expect(screen.queryByLabelText("Command output")).toBeNull();
  await user.keyboard("{Enter}");
  const pane = screen.getByLabelText("Command output");
  expect(pane.textContent).toBe(output.text);
  expect(pane.querySelector("img")).toBeNull();
  expect(screen.getByText(/Reused setup/).textContent).toContain("Branch moved");
  await user.tab();
  expect(document.activeElement).toBe(pane);
});
it("names the files of an edit, and says what was done to each when opened", async () => {
  const user = userEvent.setup();
  const files = [
    { path: "src/a.ts", action: "edit" },
    { path: "src/b.ts", action: "create" },
    { path: "src/a.ts", action: "edit" },
  ];
  const edit = { type: "draft", taskId: "t", seq: 0, createdAt: new Date().toISOString() } as const;
  const log = [
    { ...edit, payload: { ...id, revision: null, phase: "editing", files } },
    ...events({ phase: "completed", result: { ...result, exitCode: 0, stderr: "" } }),
  ];
  renderPage(<Timeline items={buildTimeline(log)} />);
  await user.click(screen.getByRole("button", { name: "Edited 2 files" }));
  screen.getByRole("button", { name: /^Edited\s*src\/a.ts, src\/b.ts(?!,)/, expanded: true });
  screen.getByText(/edit src\/a.ts\s+create src\/b.ts/);
});

it("distinguishes a queue wait from lost execution", async () => {
  const user = userEvent.setup();
  const view = renderPage(<Timeline items={buildTimeline(events({ phase: "queued" }))} />);
  expect(screen.getByText("Waiting for a free box")).toBeTruthy();
  view.unmount();
  renderPage(
    <Timeline
      items={buildTimeline(
        events({
          phase: "failed",
          result: { ...result, failure: "uncertain", exitCode: null, truncated: true },
        }),
      )}
    />,
  );
  await user.click(screen.getByRole("button", { name: /pnpm test/ }));
  expect(screen.getByText("Outcome unknown")).toBeTruthy();
  expect(screen.getByText(/may have run/)).toBeTruthy();
  expect(screen.getByText(/Output shortened/)).toBeTruthy();
});

it("shows confirmed memory pressure even when no test result was captured", async () => {
  const user = userEvent.setup();
  const log = events({
    phase: "failed",
    result: {
      ...result,
      failure: "uncertain",
      oomKilled: true,
      exitCode: null,
      durationMs: null,
      truncated: true,
    },
  });
  renderPage(<Timeline items={buildTimeline(log)} />);
  await user.click(screen.getByRole("button", { name: /Out of memory.*pnpm test/ }));
  expect(screen.getByText(/fewer workers/)).toBeTruthy();
  expect(screen.queryByText(/stopped responding/)).toBeNull();
  expect(screen.getByLabelText("Command output").textContent).toBe(output.text);
});

it.each(["queued", "running"] as const)("shows Thinking before the first %s event", (status) => {
  renderPage(
    <TaskView
      task={taskDetail({ status, finishedAt: null })}
      items={[]}
      loading={false}
      cancelling={false}
      error={null}
    >
      {null}
    </TaskView>,
  );
  expect(screen.queryByText("No activity yet.")).toBeNull();
  expect(screen.getByText("Thinking").getAttribute("role")).toBe("status");
});

it("says that a command runs, and shows the command itself only once its step is open", async () => {
  const user = userEvent.setup();
  renderPage(
    <TaskView
      task={taskDetail({ status: "running", finishedAt: null })}
      items={buildTimeline(events({ phase: "running", actualSha: sha }))}
      loading={false}
      cancelling={false}
      error={null}
    >
      {null}
    </TaskView>,
  );
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(screen.queryByText(/pnpm test/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Running a command" }));
  // The only step is open from the start, and its line does not repeat the command.
  expect(screen.getAllByText(/pnpm test/)).toHaveLength(1);
});

it("keeps command progress in the conversation and out of the title bar", () => {
  const log = events({ phase: "checkout" });
  renderPage(
    <TaskView
      task={taskDetail({ status: "running", finishedAt: null })}
      items={buildTimeline(log)}
      loading={false}
      cancelling={false}
      error={null}
    >
      {null}
    </TaskView>,
  );
  screen.getByRole("button", { name: "Checking out the repository" });
  const header = screen.getByRole("banner");
  expect(header.textContent).not.toContain("Checking out the repository");
});

it("replays the active step and changes the clock and limit only at launch", async () => {
  const log = events(
    { phase: "checkout" },
    { phase: "restoring", revision: crypto.randomUUID() },
    { phase: "setup", progress: { step: 1, total: 2, timeoutMs: 900000, registry: "npm" } },
    { phase: "setup", progress: { step: 2, total: 2, timeoutMs: 900000 } },
    { phase: "copying", restoreMs: 212, setupMs: 1111 },
    { phase: "running", actualSha: sha },
    output,
  );
  log[2]!.type = "draft";
  log[4]!.createdAt = new Date(Date.now() - 8100).toISOString();
  const display = async (count: number) => {
    const view = renderPage(<Timeline items={buildTimeline(log.slice(0, count))} />);
    await userEvent.setup().click(screen.getByRole("button"));
    const text = view.container.textContent;
    view.unmount();
    return text;
  };
  expect(await display(3)).toContain("Restoring draft");
  expect(await display(4)).toContain("Downloading Node.js packages");
  const setup = await display(5);
  expect(setup).toContain("Preparing dependencies");
  expect(setup).toContain("Step 2 of 2");
  expect(setup).toContain("8s · 900s limit");
  expect(setup).not.toContain("30s limit");
  expect(await display(6)).toContain("Copying workspace");
  expect(await display(8)).toContain("0s · 30s limit");
});
it("explains a setup miss without displaying a command duration, limit or output", async () => {
  const log = events(
    { phase: "setup" },
    {
      phase: "failed",
      result: {
        ...result,
        warm: false,
        stderr: "",
        exitCode: null,
        durationMs: null,
        failure: "setup",
        setupFailure: { reason: "metadata", dependency: "vitest" },
        timing: { restoreMs: 212, setupMs: 453 },
      },
    },
  );
  const view = renderPage(<Timeline items={buildTimeline(log)} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /Tests did not run/ }));
  expect(screen.getByText(/Dependencies for vitest could not be installed/)).toBeTruthy();
  expect(view.container.textContent).toContain("Restore 212ms · Setup 453ms");
  expect(view.container.textContent).not.toMatch(/Exit|30s limit|Command 0/);
  expect(screen.queryByLabelText("Command output")).toBeNull();
});

it("shows fresh service startup on a reused workspace and records the services that started", async () => {
  const services = ["postgres", "redis"];
  const log = events(
    { phase: "reused" },
    { phase: "services", services },
    { phase: "running", actualSha: sha },
    { phase: "completed", result: { ...result, services } },
  );
  const user = userEvent.setup();
  const live = renderPage(<Timeline items={buildTimeline(log.slice(0, 3))} />);
  await user.click(screen.getByRole("button", { name: "Starting PostgreSQL and Redis" }));
  expect(live.container.textContent).not.toMatch(/limit|Started PostgreSQL/);
  live.unmount();
  const running = renderPage(<Timeline items={buildTimeline(log.slice(0, 4))} />);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  running.unmount();
  const complete = renderPage(<Timeline items={buildTimeline(log)} />);
  await user.click(screen.getByRole("button", { name: "Ran a command" }));
  screen.getByRole("button", { name: /Exit 1.*pnpm test/, expanded: true });
  expect(screen.getByText(/Started PostgreSQL and Redis/)).toBeTruthy();
  expect(complete.container.textContent).not.toContain("Starting PostgreSQL");
});

it("reports the service that failed to start without claiming dependencies failed or tests ran", async () => {
  const log = events(
    { phase: "copying", setupMs: 83 },
    { phase: "services", services: ["postgres", "redis"] },
    {
      phase: "failed",
      result: {
        ...result,
        warm: false,
        durationMs: null,
        exitCode: null,
        stderr: "",
        failure: "setup",
        setupFailure: { reason: "service", services: ["redis"] },
        timing: { setupMs: 83 },
      },
    },
  );
  const view = renderPage(<Timeline items={buildTimeline(log)} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /Service startup failed/ }));
  expect(screen.getByText(/Could not start Redis/)).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/Dependency setup|PostgreSQL|Exit|30s limit/);
});

it("warns about unsaved shell changes even when a successful command is collapsed", async () => {
  const log = events({
    phase: "completed",
    result: {
      ...result,
      exitCode: 0,
      changes: { saved: 1, unsaved: ["assets/preview <img>.png", "notes.bin"] },
    },
  });
  renderPage(<Timeline items={buildTimeline(log)} />);
  const command = screen.getByRole("button", { name: "Ran a command" });
  expect(command.getAttribute("aria-expanded")).toBe("false");
  const warning = screen.getByText("Changes not saved to the draft");
  await userEvent.setup().click(warning);
  expect(screen.getByText("assets/preview <img>.png")).toBeTruthy();
  expect(screen.getByText("notes.bin")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});
it("warns when the workspace could not be fully inspected even without individual filenames", () => {
  renderPage(
    <Timeline
      items={buildTimeline(
        events({
          phase: "completed",
          result: { ...result, exitCode: 0, changes: { saved: 1, unsaved: [], incomplete: true } },
        }),
      )}
    />,
  );
  expect(screen.getByText(/Check the draft before publishing/)).toBeTruthy();
});
it("does not warn for fully saved shell changes", () => {
  renderPage(
    <Timeline
      items={buildTimeline(
        events({
          phase: "completed",
          result: { ...result, exitCode: 0, changes: { saved: 1, unsaved: [] } },
        }),
      )}
    />,
  );
  expect(screen.queryByText(/not saved to the draft|Check the draft before publishing/)).toBeNull();
});

const completed = (seq: number): EventDto => ({
  type: "task.completed",
  taskId: "t",
  seq,
  createdAt: new Date().toISOString(),
  payload: {
    messageId: id.messageId,
    turn: 1,
    summary: "The box failed.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
  },
});
const boxFailed = {
  phase: "failed",
  result: {
    ...result,
    failure: "infrastructure",
    boxFailure: "create",
    exitCode: null,
    durationMs: null,
    stderr: "",
  },
};

it("folds a finished turn's commands under the elapsed time, with the status first", async () => {
  const log = events(boxFailed);
  renderPage(<Timeline items={buildTimeline([...log, completed(3)])} />);
  expect(screen.getByText("The box failed.")).toBeTruthy();
  expect(screen.queryByText("Box failed")).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Worked for/ }));
  screen.getByRole("button", { name: /^Box failed.*pnpm test/, expanded: true });
  screen.getByText("A box could not be started, after several tries. The command did not run.");
});

it("folds commands from a turn that failed and does not present unfinished ones as running", async () => {
  const failed: EventDto = {
    ...completed(3),
    type: "task.failed",
    payload: { error: "Interrupted" },
  };
  renderPage(
    <Timeline items={buildTimeline([...events({ phase: "running", actualSha: sha }), failed])} />,
  );
  expect(screen.queryByText("Running a command")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Worked for/ }));
  screen.getByRole("button", { name: /^Did not finish.*pnpm test/ });
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps unsaved change warnings visible when their command is folded", async () => {
  const log = events({
    phase: "completed",
    result: { ...result, exitCode: 0, changes: { saved: 0, unsaved: ["notes.bin"] } },
  });
  renderPage(<Timeline items={buildTimeline([...log, completed(3)])} />);
  expect(screen.queryByText("pnpm test")).toBeNull();
  expect(screen.getByText("Changes not saved to the draft")).toBeTruthy();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Worked for/ }));
  expect(screen.getAllByText("Changes not saved to the draft")).toHaveLength(1);
});

it("shows only the current status while a command is in progress", () => {
  renderPage(<Timeline live items={buildTimeline(events({ phase: "setup" }))} />);
  expect(screen.getByRole("button").textContent).toBe("Preparing dependencies");
});
