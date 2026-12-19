// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Timeline } from "../src/components/timeline";
import { buildTimeline, summarize } from "../src/lib/activity";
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
  expect(summarize(log).step).toBe("execution.continuing");
  expect(summarize(log.slice(0, 4)).step).toBe("execution.running");
  renderPage(<Timeline items={buildTimeline(log)} />);
  const button = screen.getByRole("button", { name: /pnpm test/ });
  expect(button.textContent).toContain("Exit 1");
  expect(screen.queryByLabelText("Command output")).toBeNull();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard("{Enter}");
  const pane = screen.getByLabelText("Command output");
  expect(pane.textContent).toBe(output.text);
  expect(pane.querySelector("img")).toBeNull();
  expect(screen.getByText(/Reused setup/).textContent).toContain("Branch moved");
  await user.tab();
  expect(document.activeElement).toBe(pane);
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
