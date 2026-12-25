// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes, useNavigate } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { disagreement, pendingInput, taskDetail } from "./task-detail";

const running = taskDetail({ status: "running", finishedAt: null });
const waiting = { ...running, status: "awaiting_input", pendingInput } satisfies TaskDetailDto;

function openTask(task: TaskDetailDto, client: Partial<AgentFactoryClient> = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      ...client,
    },
  });
}

it.each(["Enter", "Send message"])("keeps focus after the first message via %s", async (send) => {
  const user = userEvent.setup();
  const chat = taskDetail({ ...running, workflow: "conversation" });
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<TaskPage />} />
      </Routes>
    </ComposerDock>,
    {
      path: "*",
      client: {
        catalog: async () => ({
          tlas: [
            {
              key: "DEV",
              name: "Development",
              description: "",
              repos: [{ name: "api", slug: "team/api", description: "", aliases: [] }],
            },
          ],
          conversationsAvailable: true,
          chatWorkspace: true,
          workspaceEnvironments: true,
          projects: true,
        }),
        projects: async () => [
          {
            id: "alpha",
            name: "Launch",
            profile: "auto",
            version: 1,
            repositories: [{ tla: "DEV", repo: "api" }],
          },
        ],
        createConversation: async () => chat,
        getTask: async () => chat,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  await user.click(await screen.findByRole("button", { name: "No project" }));
  await user.click(await screen.findByRole("option", { name: "Launch" }));
  await user.type(await screen.findByRole("textbox", { name: "Message" }), "Hello");
  if (send === "Enter") await user.keyboard("{Enter}");
  else await user.click(screen.getByRole("button", { name: send }));
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await waitFor(() => expect(box).toHaveProperty("readOnly", false));
  await user.keyboard("Follow up");
  expect(box).toHaveProperty("value", "Follow up");
});

it("shows the original automation reason after a manual follow-up", async () => {
  openTask({
    ...running,
    startSource: "automatic",
    startTrigger: "conflict",
    followUpSource: "manual",
  });
  const badge = await screen.findByText("Automatic");
  expect(screen.getByText("MR automation")).toBeDefined();
  expect(screen.queryByText("MCP")).toBeNull();
  expect(screen.queryByText("Automatic follow-up")).toBeNull();
  badge.focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain("Merge conflicts");
});

it("keeps the MCP origin visible alongside an automatic follow-up", async () => {
  openTask({
    ...running,
    startSource: "mcp",
    followUpSource: "automatic",
    followUpTrigger: "comment",
  });
  const badge = await screen.findByText("MCP");
  expect(screen.getByText("Automatic follow-up")).toBeDefined();
  expect(screen.getByText("You via MCP")).toBeDefined();
  badge.focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain("Started by an agent via MCP");
});

it("replays history once, tails from its last event and stops listening on exit", async () => {
  const message = (seq: number, text: string): EventDto => ({
    taskId: running.id,
    seq,
    type: "agent.message",
    createdAt: running.createdAt,
    payload: { role: "author", text },
  });
  const first = message(7, "Found the typo.");
  const streamEvents = vi.fn<AgentFactoryClient["streamEvents"]>(async function* () {
    yield first;
    yield message(8, "Fixed it.");
  });
  const page = openTask(running, { listEvents: async () => ({ events: [first] }), streamEvents });
  await screen.findByText("Fixed it.");
  expect(screen.getAllByText("Found the typo.")).toHaveLength(1);
  expect(streamEvents).toHaveBeenCalledWith(running.id, expect.objectContaining({ after: 7 }));
  const signal = streamEvents.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  page.unmount();
  expect(signal?.aborted).toBe(true);
});

it("shows one short update when a long report is followed by a submission", async () => {
  const user = userEvent.setup();
  const lead = "I ported the first package. The worker still uses the original adapter.";
  const details = "The remaining packages still need tests.";
  const summary = "Added the workspace and the first package.";
  const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
    taskId: running.id,
    createdAt: running.createdAt,
    seq,
    type,
    payload,
  });
  openTask(running, {
    listEvents: async () => ({
      events: [
        event(1, "agent.message", {
          role: "author",
          text: [lead, "**Remaining work**", details, "- Check compatibility.\n".repeat(15)].join(
            "\n\n",
          ),
        }),
        event(2, "task.log", { kind: "agent.timing", message: "Took 2m." }),
      ],
    }),
    async *streamEvents() {
      yield event(3, "step.finished", { step: "implement", summary });
      yield event(4, "step.started", { step: "verify" });
    },
  });
  const activity = within(await screen.findByRole("list", { name: "Activity" }));
  await activity.findByText("Running checks");
  expect(screen.getByText(lead)).toBeDefined();
  expect(screen.queryByText(details)).toBeNull();
  expect(screen.queryByText(summary)).toBeNull();
  const toggle = screen.getByRole("button", { name: "Show details", expanded: false });
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("Remaining work").tagName).toBe("STRONG");
  expect(screen.getByText(details)).toBeDefined();
  expect(screen.getByText(summary)).toBeDefined();
  expect(screen.getAllByText(lead)).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Hide details", expanded: true }));
  expect(screen.queryByText(details)).toBeNull();
  expect(activity.getByText("Running checks")).toBeDefined();
});

it("keeps the last event and stream error visible if both arrive in one frame", async () => {
  openTask(running, {
    async *streamEvents() {
      yield {
        taskId: running.id,
        seq: 1,
        type: "task.log",
        createdAt: running.createdAt,
        payload: { message: "Cloning repository" },
      };
      throw new ApiError(403, "forbidden", "Activity unavailable");
    },
  });
  await screen.findByText("Cloning repository");
  expect(screen.getByRole("alert").textContent).toContain("Activity unavailable");
  expect(screen.getByRole("button", { name: "Stop task" })).toBeDefined();
});

it("explains a missing task without exposing the API error", async () => {
  openTask(running, {
    getTask: async () => {
      throw new ApiError(404, "not_found", "internal message");
    },
  });
  expect(screen.getByText("Loading task…")).toBeDefined();
  expect((await screen.findByRole("alert")).textContent).toBe("This task doesn't exist.");
  expect(screen.getByRole("link", { name: "Tasks" }).getAttribute("href")).toBe("/");
});

it("cancels work and can restart it with the default instructions", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn().mockResolvedValue(taskDetail());
  const sendMessage = vi.fn().mockResolvedValue(running);
  openTask(running, { cancel, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  await user.type(box, "  {Enter}Change direction");
  expect(cancel).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Stop task" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
  await user.clear(box);
  await user.click(screen.getByRole("button", { name: "Stop task" }));
  await user.click(await screen.findByRole("button", { name: "Resume task" }));
  await screen.findByRole("button", { name: "Stop task" });
  expect(cancel).toHaveBeenCalledWith(running.id);
  expect(sendMessage).toHaveBeenCalledWith(running.id, { text: "Continue where you left off." });
});

it("keeps a draft when another tab cancels, dismisses the stale conflict and clears it only after retry", async () => {
  const user = userEvent.setup();
  const getTask = vi.fn().mockResolvedValueOnce(running).mockResolvedValue(taskDetail());
  const sendMessage = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, "conflict", "Cancelled elsewhere"))
    .mockResolvedValue(running);
  openTask(running, { getTask, sendMessage });
  const field = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(field, "Add tests{Shift>}{Enter}{/Shift}too{Enter}");
  const retry = await screen.findByRole("button", { name: "Send and resume" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(field).toHaveProperty("value", "Add tests\ntoo");
  await user.click(retry);
  await waitFor(() => expect(field).toHaveProperty("value", ""));
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect(sendMessage).toHaveBeenLastCalledWith(running.id, { text: "Add tests\ntoo" });
});

it("recovers hidden questions on an older no-change completion and accepts a follow-up", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn().mockResolvedValue(running);
  const old = taskDetail({
    status: "completed",
    phase: "done",
    result: { kind: "no_changes", reason: "See the questions." },
    unansweredQuestions: "**Which part first?**\n\n- CLI\n- API",
  });
  openTask(old, {
    sendMessage,
    listEvents: async () => ({
      events: [
        {
          type: "task.completed",
          taskId: old.id,
          seq: 1,
          createdAt: old.createdAt,
          payload: { summary: "See the questions." },
        },
      ],
    }),
  });
  await screen.findByText("Which part first?");
  expect(screen.getByText("See the questions.")).toBeDefined();
  expect(screen.queryByText(/^(completed|done)$/i)).toBeNull();
  await user.type(screen.getByRole("textbox", { name: "Message the agents" }), "CLI first.{Enter}");
  expect(sendMessage).toHaveBeenCalledWith(old.id, { text: "CLI first." });
});

const questions = [
  { question: "Which part?", options: ["API", "Worker", "Both"] },
  { question: "Which checks?", options: [] },
];

it("cancels a recovered clarification without submitting any draft answers", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn().mockResolvedValue(taskDetail());
  const sendMessage = vi.fn();
  const reply = vi.fn();
  const old = taskDetail({
    status: "completed",
    phase: "done",
    result: { kind: "no_changes", reason: "See questions." },
    unansweredQuestions: "**Which part?**",
    clarificationQuestions: questions,
  });
  openTask(old, { cancel, sendMessage, reply });
  await user.click(await screen.findByRole("button", { name: /Worker/ }));
  await user.keyboard("Not sure");
  await user.click(screen.getByRole("button", { name: "Cancel task" }));
  await screen.findByRole("button", { name: "Resume task" });
  expect(screen.queryByText("Needs input")).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(old.id);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
});

it("lets the requester choose, revise and write clarification answers before replying once", async () => {
  const user = userEvent.setup();
  const reply = vi.fn().mockRejectedValueOnce(new Error("Try again")).mockResolvedValue(running);
  openTask(
    {
      ...waiting,
      clarificationQuestions: questions,
      pendingInput: {
        ...pendingInput,
        kind: "clarification",
        options: [],
        details: null,
        question: "Fallback",
      },
    },
    { reply },
  );
  const first = within(await screen.findByRole("region", { name: "Which part?" }));
  expect(screen.queryByText("Fallback")).toBeNull();
  expect(screen.getByText("1 of 2")).toBeDefined();
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(document.activeElement).toBe(first.getByRole("button", { name: /Both/ }));
  await user.keyboard("3");
  expect(screen.getByText("2 of 2")).toBeDefined();
  expect(document.activeElement).toBe(
    within(screen.getByRole("region", { name: "Which checks?" })).getByRole("textbox"),
  );
  await user.keyboard("2 suites");
  await user.click(screen.getByRole("button", { name: "Previous question" }));
  expect(first.getByRole("button", { pressed: true }).textContent).toContain("Both");
  await user.click(first.getByRole("button", { name: /Worker/ }));
  expect(reply).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("Try again");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  expect(reply).toHaveBeenLastCalledWith(running.id, {
    inputId: pendingInput.id,
    text: "1. Worker\n2. 2 suites",
  });
});

it("sends answers to recovered questions as one follow-up with the question context", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn().mockResolvedValue(running);
  const old = taskDetail({
    status: "completed",
    phase: "done",
    result: { kind: "no_changes", reason: "See questions." },
    unansweredQuestions: "**Which part?**\n\n- API\n- Worker\n- Both\n\n**Which checks?**",
    clarificationQuestions: questions,
  });
  openTask(old, { sendMessage });
  await user.click(await screen.findByRole("button", { name: /API/ }));
  await user.keyboard("cargo test{Enter}");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(old.id, {
    text: "Which part?\nAPI\n\nWhich checks?\ncargo test",
  });
});

it("keeps the option id for a single clarification", async () => {
  const user = userEvent.setup();
  const reply = vi.fn().mockResolvedValue(running);
  openTask(
    {
      ...waiting,
      clarificationQuestions: [{ question: "Which part?", options: ["API"] }],
      pendingInput: {
        ...pendingInput,
        kind: "clarification",
        question: "Which part?",
        options: [{ id: "1", label: "API" }],
        details: null,
      },
    },
    { reply },
  );
  await user.click(await screen.findByRole("button", { name: /API/ }));
  expect(reply).toHaveBeenCalledExactlyOnceWith(running.id, {
    inputId: pendingInput.id,
    choice: "1",
  });
});

it("keeps the written reply fallback when the server only has question text", async () => {
  const user = userEvent.setup();
  const reply = vi.fn().mockResolvedValue(running);
  openTask(
    {
      ...waiting,
      pendingInput: {
        ...pendingInput,
        kind: "clarification",
        options: [],
        details: null,
        question:
          "**What should move first?**\n\n- The CLI\n- The API\n\n**Which checks should run?**",
      },
    },
    { reply },
  );
  expect(await screen.findByText("What should move first?")).toBeDefined();
  expect(screen.getByText("Which checks should run?")).toBeDefined();
  expect(screen.queryByText("Done")).toBeNull();
  await user.type(
    screen.getByRole("textbox", { name: "Your answer" }),
    "CLI first. Run both.{Enter}",
  );
  expect(reply).toHaveBeenCalledWith(running.id, {
    inputId: pendingInput.id,
    text: "CLI first. Run both.",
  });
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull());
});

it("only lets the requester decide, even by keyboard shortcut", async () => {
  const user = userEvent.setup();
  const reply = vi.fn();
  openTask({ ...waiting, mine: false, requester: { displayName: "Jo" } }, { reply });
  await screen.findByText("This task doesn't exist.");
  expect(screen.queryByText("Waiting for Jo's answer")).toBeNull();
  await user.keyboard("1{Enter}");
  expect(reply).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop task" })).toBeNull();
});

it("allows revising a decision before submitting the complete set in finding order", async () => {
  const user = userEvent.setup();
  const reply = vi.fn().mockResolvedValue(running);
  const second = {
    findingId: "R1-F2",
    decisionPrompt: {
      question: "Allow coupons?",
      accept: "Yes, keep coupons.",
      fix: "No, remove coupons.",
    },
  };
  openTask(
    {
      ...waiting,
      pendingInput: { ...pendingInput, details: { disagreements: [disagreement, second] } },
    },
    { reply },
  );
  const first = within(await screen.findByRole("region", { name: disagreement.title }));
  expect(document.activeElement).toBe(first.getByRole("button", { name: /Yes, because/ }));
  await user.keyboard("2");
  expect(screen.getByText("2 of 2")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Previous question" }));
  expect(first.getByRole("button", { pressed: true }).textContent).toContain("No, because");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(document.activeElement).toBe(first.getByRole("textbox"));
  await user.keyboard("Ship 12 orders");
  expect(screen.getByRole("button", { name: "Next question" })).toHaveProperty("disabled", true);
  await user.keyboard("{Enter}");
  expect(reply).not.toHaveBeenCalled();
  await user.keyboard("1");
  await screen.findByRole("textbox", { name: "Message the agents" });
  expect(reply).toHaveBeenCalledExactlyOnceWith(running.id, {
    inputId: pendingInput.id,
    decisions: [
      { findingId: "R1-F1", decision: "fix", note: "Ship 12 orders" },
      { findingId: "R1-F2", decision: "accept" },
    ],
  });
});

it.each(["repo_confirmation", "future_question"])(
  "lets the owner retry a rejected %s choice with a written reply",
  async (kind) => {
    const user = userEvent.setup();
    const reply = vi.fn().mockRejectedValueOnce(new Error("Try again")).mockResolvedValue(running);
    openTask(
      {
        ...waiting,
        pendingInput: {
          ...pendingInput,
          kind,
          question: "Which project?",
          options: [{ id: "docs", label: "Documentation" }],
        },
      },
      { reply },
    );
    await user.click(await screen.findByRole("button", { name: "Documentation" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Try again");
    expect(reply).toHaveBeenCalledWith(running.id, { inputId: pendingInput.id, choice: "docs" });
    await user.type(screen.getByRole("textbox"), " website {Enter}");
    await screen.findByRole("textbox", { name: "Message the agents" });
    expect(reply).toHaveBeenLastCalledWith(running.id, {
      inputId: pendingInput.id,
      text: "website",
    });
  },
);

it("keeps remote images and raw HTML inert in the agent's report", async () => {
  const user = userEvent.setup();
  const text = [
    "# Review",
    "",
    "![evidence](https://example.org/private.png)",
    "",
    '<img src="https://example.org/tracker.png">',
    "",
    "| Check | Result |",
    "| --- | --- |",
    "| Tests | Passed |",
    "",
    "> [Build log](https://example.org/build)",
  ].join("\n");
  openTask(running, {
    listEvents: async () => ({
      events: [
        {
          taskId: running.id,
          createdAt: running.createdAt,
          seq: 1,
          type: "agent.message",
          payload: { role: "reviewer", text },
        },
      ],
    }),
  });
  const report = within(await screen.findByRole("list", { name: "Activity" }));
  expect(report.queryByRole("img", { hidden: true })).toBeNull();
  await user.click(report.getByRole("button", { name: "Show details" }));
  expect(report.queryByRole("img", { hidden: true })).toBeNull();
  expect(report.getByRole("link", { name: "evidence" }).getAttribute("href")).toBe(
    "https://example.org/private.png",
  );
  expect(report.getByRole("link", { name: "Build log" }).getAttribute("rel")).toContain(
    "noreferrer",
  );
  expect(report.getByRole("cell", { name: "Passed" })).toBeDefined();
  expect(report.getByRole("heading", { level: 3, name: "Review" })).toBeDefined();
});

it("shows existing check failures and their output on demand without repeating the task error", async () => {
  const user = userEvent.setup();
  const event = { taskId: running.id, createdAt: running.createdAt };
  const error = "Verification stopped";
  openTask(taskDetail({ status: "failed", error }), {
    listEvents: async () => ({
      events: [
        { ...event, seq: 1, type: "step.started", payload: { step: "verify" } },
        {
          ...event,
          seq: 2,
          type: "verify.result",
          payload: {
            command: "pnpm lint",
            passed: false,
            failedOnBase: true,
            output: "Unused import",
          },
        },
        { ...event, seq: 3, type: "task.failed", payload: { error } },
      ],
    }),
  });
  const work = await screen.findByRole("button", { name: "Worked for 0s" });
  expect(screen.getAllByText(error)).toHaveLength(1);
  await user.click(work);
  await user.click(await screen.findByRole("button", { name: /1 check.*1 failed/ }));
  const check = screen.getByRole("button", { name: /pnpm lint.*fails on base too/ });
  expect(screen.queryByText("Unused import")).toBeNull();
  await user.click(check);
  expect(screen.getByText("Unused import")).toBeDefined();
  expect(screen.getAllByText(error)).toHaveLength(1);
});

it("copies the published branch, and offers no containers when there are none", async () => {
  const user = userEvent.setup();
  const result = {
    kind: "branch",
    branch: "docs/follow-up",
    commit: "1234567890abcdef",
    url: null,
  } as const;
  openTask(taskDetail({ status: "completed", result }), {
    listRunners: async () => {
      throw new ApiError(404, "not_found", "No runners");
    },
    listSandboxes: async () => ({ runtime: "podman", sandboxes: [] }),
  });
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  await user.click(await screen.findByRole("button", { name: "Copy branch" }));
  expect(await navigator.clipboard.readText()).toBe(result.branch);
  expect(screen.queryByRole("button", { name: /box/i })).toBeNull();
});

it("only sends the workspace deadline once the owner is viewing a nearly expired task", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const warmExpiresAt = new Date(now + 30_000).toISOString();
  const extendWorkspace = vi.fn().mockResolvedValue(taskDetail());
  const task = taskDetail({ status: "completed", warmExpiresAt, canExtendWorkspace: true });
  openTask(task, { extendWorkspace });
  await screen.findByRole("heading", { name: "Update docs" });
  const check = () => document.dispatchEvent(new Event("visibilitychange"));
  visibility.mockReturnValue("visible");
  check();
  expect(extendWorkspace).not.toHaveBeenCalled();
  clock.mockReturnValue(now + 20_000);
  visibility.mockReturnValue("hidden");
  check();
  expect(extendWorkspace).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  check();
  check();
  expect(extendWorkspace).toHaveBeenCalledExactlyOnceWith(task.id, warmExpiresAt);
});

it("never extends someone else’s workspace even on a stale grant", async () => {
  const warmExpiresAt = new Date(Date.now() + 10_000).toISOString();
  const extendWorkspace = vi.fn().mockResolvedValue(taskDetail());
  openTask(taskDetail({ mine: false, warmExpiresAt, canExtendWorkspace: true }), {
    extendWorkspace,
  });
  await screen.findByText("This task doesn't exist.");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(extendWorkspace).not.toHaveBeenCalled();
});

it("replays compaction and updates the open context meter when the agent resumes", async () => {
  const user = userEvent.setup();
  const base = { taskId: running.id, createdAt: running.createdAt };
  const snapshot = (seq: number, compacting: boolean): EventDto => ({
    ...base,
    type: "task.log",
    seq,
    payload: {
      kind: "agent.context",
      role: "author",
      used: compacting ? 180000 : 24000,
      limit: 200000,
      instructions: 2000,
      messages: 4000,
      agent: 8000,
      tools: compacting ? 166000 : 10000,
      estimated: compacting,
      compacting,
    },
  });
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  openTask(running, {
    listEvents: async () => ({
      events: [
        { ...base, type: "step.started", seq: 1, payload: { step: "implement" } },
        snapshot(2, true),
      ],
    }),
    async *streamEvents() {
      await ready;
      yield snapshot(3, false);
    },
  });
  await screen.findByText("Automatically compacting.");
  expect(screen.queryByText("Thinking")).toBeNull();
  const meter = screen.getByRole("button", { name: /Author context window, 90% used/ });
  expect(meter.closest("form")).toBe(
    screen.getByRole("textbox", { name: "Message the agents" }).closest("form"),
  );
  expect(within(screen.getByRole("banner")).queryByText(/^\d+(s|m)/)).toBeNull();
  meter.focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain("≈ 180,000 / 200,000 tokens");
  resume();
  await screen.findByRole("button", { name: /Author context window, 12% used/ });
  expect(screen.queryByText("Automatically compacting.")).toBeNull();
  expect(screen.getByText("Thinking")).toBeDefined();
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip.textContent).toBe(
    "Author context window" + "12% used (88% left)" + "24,000 / 200,000 tokens",
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  await user.click(meter);
  expect(await screen.findByRole("tooltip")).toBeDefined();
});

it("keeps showing the last context usage after the agent finishes", async () => {
  const base = { taskId: answered.id, createdAt: answered.createdAt };
  openTask(answered, {
    listEvents: async () => ({
      events: [
        { ...base, type: "step.started", seq: 1, payload: { step: "implement" } },
        {
          ...base,
          type: "task.log",
          seq: 2,
          payload: {
            kind: "agent.context",
            role: "author",
            used: 24000,
            limit: 200000,
            instructions: 2000,
            messages: 4000,
            agent: 8000,
            tools: 10000,
            estimated: false,
            compacting: false,
          },
        },
        { ...base, type: "task.completed", seq: 3, payload: { turn: 1, summary: "Done." } },
      ],
    }),
  });
  expect(
    await screen.findByRole("button", { name: /Author context window, 12% used/ }),
  ).toBeDefined();
});

it("replays and streams one private reply and accepts a follow-up without querying boxes", async () => {
  const user = userEvent.setup();
  const chat = { ...running, workflow: "conversation" as const };
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => chat);
  const listRunners = vi.fn();
  const taskChanges = vi.fn();
  const delta = (seq: number, text: string): EventDto => ({
    seq,
    taskId: chat.id,
    type: "agent.message",
    payload: { text, role: "author", messageId: "answer-1" },
    createdAt: chat.createdAt,
  });
  openTask(chat, {
    sendMessage,
    listRunners,
    taskChanges,
    listEvents: async () => ({ events: [delta(1, "Hello ")] }),
    async *streamEvents() {
      yield delta(1, "Hello ");
      yield delta(2, "there");
    },
  });
  await screen.findByText("Hello there");
  expect(screen.queryByText("Private chat")).toBeNull();
  expect(screen.queryByText("Answering")).toBeNull();
  await user.type(screen.getByRole("textbox", { name: "Message the agents" }), "Why?{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].requestId).toBeTruthy();
  expect(sendMessage.mock.calls[0]?.[1].text).toBe("Why?");
  expect(listRunners).not.toHaveBeenCalled();
  expect(taskChanges).not.toHaveBeenCalled();
});

const answered = taskDetail({ workflow: "conversation", status: "completed" });
const promptSuggestion = "Show me a retry example";
const completion: EventDto = {
  taskId: answered.id,
  seq: 2,
  createdAt: answered.createdAt,
  type: "task.completed",
  payload: { turn: 1, messageId: "answer-1", summary: "Retry on timeouts.", promptSuggestion },
};

it("offers the final reply's suggestion immediately and only sends the edited draft on Enter", async () => {
  const user = userEvent.setup();
  const chat = { ...running, workflow: "conversation" as const };
  const sendMessage = vi.fn().mockResolvedValue({ ...chat, turns: 2 });
  let finish!: () => void;
  const final = new Promise<void>((resolve) => (finish = resolve));
  openTask(chat, {
    sendMessage,
    async *streamEvents() {
      yield {
        ...completion,
        seq: 1,
        type: "agent.message",
        payload: { role: "author", messageId: "answer-1", text: "Retry" },
      };
      await final;
      yield completion;
    },
  });
  await screen.findByText("Retry");
  const box = screen.getByRole("textbox", { name: "Message the agents" });
  await user.click(box);
  expect(box).toHaveProperty("placeholder", "Ctrl ↵ to queue");
  finish();
  await screen.findByText("Retry on timeouts.");
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  expect(box).toHaveProperty("value", "");
  await user.keyboard("{Enter}");
  expect(fireEvent.keyDown(box, { key: "Tab", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(box, { key: "Tab", ctrlKey: true })).toBe(true);
  expect(box).toHaveProperty("value", "");
  await user.tab();
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", promptSuggestion);
  expect(sendMessage).not.toHaveBeenCalled();
  await user.keyboard(" in Python{Enter}");
  await waitFor(() => expect(box).toHaveProperty("value", ""));
  expect(box).toHaveProperty("placeholder", "Ctrl ↵ to queue");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    chat.id,
    expect.objectContaining({
      text: promptSuggestion + " in Python",
    }),
  );
});

it("keeps a replayed suggestion optional and leaves modified Tab and drafts alone", async () => {
  const user = userEvent.setup();
  openTask(answered, { listEvents: async () => ({ events: [completion] }) });
  const box = await screen.findByPlaceholderText(promptSuggestion);
  expect(screen.queryByRole("button", { name: "Insert suggestion" })).toBeNull();
  await user.click(box);
  await user.tab({ shift: true });
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "");
  await user.type(box, "My own question");
  await user.tab();
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "My own question");
  await user.clear(box);
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.keyboard("{Escape}");
  expect(box).toHaveProperty("placeholder", "Send a message…");
  await user.tab();
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "");
});

it("restores the same suggestion after erasing typed or Tab-inserted text", async () => {
  const user = userEvent.setup();
  openTask(answered, { listEvents: async () => ({ events: [completion] }) });
  const box = await screen.findByPlaceholderText(promptSuggestion);
  await user.type(box, "x{Backspace}");
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.tab();
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", promptSuggestion);
  await user.keyboard(" in Python");
  await user.clear(box);
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.tab();
  expect(box).toHaveProperty("value", promptSuggestion);
});

it("does not offer an earlier turn's suggestion while the next reply is pending", async () => {
  openTask(
    { ...answered, status: "running", turns: 2 },
    {
      listEvents: async () => ({ events: [completion] }),
    },
  );
  await screen.findByText("Retry on timeouts.");
  expect(screen.getByRole("textbox", { name: "Message the agents" })).toHaveProperty(
    "placeholder",
    "Ctrl ↵ to queue",
  );
});

it("distinguishes a file with the same name as a plugin when using the keyboard", async () => {
  const user = userEvent.setup();
  openTask(
    { ...answered, tla: "DEV", repo: "app" },
    {
      plugins: async () => ({ plugins: [{ id: "jira", configured: true, connected: true }] }),
      repositoryFiles: async () => ({ paths: ["Jira"], truncated: false }),
    },
  );
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "Read @");
  const plugins = await screen.findByRole("group", { name: "Plugins" });
  within(plugins).getByRole("option", { name: /Jira Search/ });
  within(screen.getByRole("group", { name: "Files" })).getByText("Type to search files");
  await user.keyboard("jira");
  await screen.findByRole("option", { name: "Jira" });
  await screen.findByRole("option", { name: /Jira Search/ });
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.getByTitle("Jira").textContent).toBe("Jira");
  expect(screen.queryByRole("link", { name: "Jira" })).toBeNull();
});

it("offers pinned primary and context files for follow-ups without queueing a selection", async () => {
  const user = userEvent.setup();
  const repositoryFiles = vi.fn<AgentFactoryClient["repositoryFiles"]>().mockResolvedValue({
    paths: ["src/handler.ts"],
    truncated: false,
  });
  const sendMessage = vi.fn();
  openTask(
    {
      ...running,
      workflow: "conversation",
      repo: "app",
      tla: "DEV",
      chat: {
        execute: true,
        edit: true,
        images: false,
        scopeVersion: 3,
        repositories: [
          { tla: "DEV", repo: "app", slug: "team/app" },
          { tla: "DEV", repo: "lib", slug: "team/lib" },
        ],
      },
    },
    { repositoryFiles, sendMessage },
  );
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "Read @hand");
  await user.click(await screen.findByRole("option", { name: /DEV\/lib/ }));
  expect(repositoryFiles).toHaveBeenCalledWith({ taskId: running.id, version: 3, source: 1 });
  expect(repositoryFiles).toHaveBeenCalledWith({ taskId: running.id, version: 3, source: 0 });
  await user.keyboard("then @hand");
  await screen.findByRole("option", { name: /DEV\/lib/ });
  await user.keyboard("{Enter}too");
  const editor = screen.getByRole("textbox", { name: "Message the agents" });
  expect(within(editor).getByTitle("DEV/lib/src/handler.ts").textContent).toBe("handler.ts");
  expect(within(editor).getByTitle("src/handler.ts").textContent).toBe("handler.ts");
  expect(editor.textContent).toBe("Read handler.ts then handler.ts too");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("navigates slash commands in the message box and archives without sending a message", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  const sendMessage = vi.fn();
  openTask(task, { setArchived, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  const list = screen.getByRole("listbox", { name: "Slash commands" });
  expect(box.getAttribute("aria-controls")).toBe(list.id);
  const options = within(list).getAllByRole("option");
  expect(within(list).queryByRole("option", { name: /^tasks / })).toBeNull();
  expect(within(list).getByRole("option", { name: "new New chat" })).toBeDefined();
  expect(list.textContent).not.toContain("/");
  const selected = () => within(list).getByRole("option", { selected: true });
  expect(within(list).queryByRole("option", { selected: true })).toBeNull();
  expect(box.getAttribute("aria-activedescendant")).toBeNull();
  expect(screen.getByRole("button", { name: "Run" })).toHaveProperty("disabled", true);
  await user.keyboard("{Enter}");
  expect(box).toHaveProperty("value", "/");
  await user.keyboard("{ArrowDown}");
  expect(selected()).toBe(options[0]);
  await user.keyboard("{ArrowUp}");
  expect(selected()).toBe(options.at(-1));
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(selected()).toBe(options[1]);
  expect(box.getAttribute("aria-activedescendant")).toBe(selected().id);
  expect(document.activeElement).toBe(box);
  await user.keyboard("arc");
  expect(within(list).getAllByRole("option")).toHaveLength(1);
  expect(selected().textContent).toBe("archive Archive this chat");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(setArchived).toHaveBeenCalledExactlyOnceWith(task.id, true));
  expect(sendMessage).not.toHaveBeenCalled();
});

it("copies a chat link by clicking a command, then opens Changes from the keyboard", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  openTask(task);
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  await user.click(screen.getByRole("option", { name: /^copy-link / }));
  expect(await navigator.clipboard.readText()).toBe(location.origin + location.pathname);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(box).toHaveProperty("value", "");
  expect(document.activeElement).toBe(box);
  await user.keyboard("/changes{Enter}");
  await screen.findByRole("tab", { name: "Changes" });
  expect(box).toHaveProperty("value", "");
});

it("finds commands by alternate names and skips unavailable side chats", async () => {
  const user = userEvent.setup();
  openTask(running);
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  for (const [query, name] of [
    ["diff", "changes"],
    ["url", "copy-link"],
    ["cancel", "stop"],
    ["home", "new"],
    ["s", "stop"],
  ]) {
    await user.clear(box);
    await user.type(box, "/" + query);
    expect(screen.getByRole("option", { selected: true }).textContent?.split(" ")[0]).toBe(name);
  }
  await user.clear(box);
  await user.type(box, "/hide");
  expect(screen.getByRole("option", { name: /^archive / }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.clear(box);
  await user.type(box, "/btw");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("runs the highlighted command from the footer and keeps the message box focused", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn();
  openTask(running, { sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(screen.getByRole("option", { selected: true }).textContent).toMatch(/^copy-link /);
  await user.click(screen.getByRole("button", { name: "Run" }));
  expect(await navigator.clipboard.readText()).toBe(location.origin + location.pathname);
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", "");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps unavailable commands out of the queue and lets a running task stop", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn().mockResolvedValue(taskDetail());
  const setArchived = vi.fn();
  const sendMessage = vi.fn();
  openTask(running, { cancel, setArchived, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/archive");
  expect(screen.getByRole("option", { name: /^archive / }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.keyboard("{Enter}{Control>}{Enter}{/Control}");
  expect(setArchived).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  await user.clear(box);
  await user.keyboard("/stop{Enter}");
  await screen.findByRole("button", { name: "Resume task" });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(running.id);
  expect(sendMessage).not.toHaveBeenCalled();
});

it("leaves dismissed commands, paths and multiline input available as normal text", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn().mockResolvedValue(running);
  openTask(running, { sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/stop{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(box).toHaveProperty("value", "/stop");
  await user.keyboard("{Shift>}{Enter}{/Shift}check /tasks");
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.clear(box);
  await user.keyboard("/changes/src{Control>}{Enter}{/Control}");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    running.id,
    expect.objectContaining({ text: "/changes/src", queue: true }),
  );
});

/** Opens a chat beside the chat list, to see where the page goes. */
function openTaskWithList(
  task: TaskDetailDto,
  client: Partial<AgentFactoryClient> = {},
  route = `/c/${task.id}`,
) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(
    <Routes>
      <Route path="/c/:id" element={<TaskPage />} />
      <Route path="/" element={<BackPage name="All chats" />} />
      <Route path="/previous" element={<Link to={`/c/${task.id}`}>Open chat</Link>} />
    </Routes>,
    {
      path: "*",
      route,
      client: {
        getTask: async () => task,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
        ...client,
      },
    },
  );
}

function BackPage({ name }: { name: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      {name}
    </button>
  );
}

it("archives a stopped chat from its menu, copies its ID and leaves its page", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  openTaskWithList(task, { setArchived });
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Copy chat ID" }));
  expect(await navigator.clipboard.readText()).toBe(task.id);

  await user.click(screen.getByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(setArchived).toHaveBeenCalledWith(task.id, true));
  expect(await screen.findByText("All chats")).toBeDefined();
});

it("keeps an archived chat out of the history, so Back skips it", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  openTaskWithList(task, { setArchived }, "/previous");
  await user.click(screen.getByRole("link", { name: "Open chat" }));
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await user.click(await screen.findByRole("button", { name: "All chats" }));
  expect(await screen.findByRole("link", { name: "Open chat" })).toBeDefined();
});

it("leaves an archived chat for the list and keeps a working one out of the archive", async () => {
  const user = userEvent.setup();
  const archived = taskDetail({ status: "completed", archivedAt: "2026-12-20T10:00:00.000Z" });
  const view = openTaskWithList(archived);
  expect(await screen.findByText("All chats")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
  view.unmount();

  openTask(running);
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  const item = await screen.findByRole("menuitem", { name: "Archive" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
});

it("keeps an open panel in place while the task loads, so nothing shifts when it arrives", async () => {
  sessionStorage.setItem(`agent-factory.changes-panel:${running.id}`, "open");
  try {
    openTask(running, { getTask: () => new Promise<never>(() => undefined) });
    expect(screen.getByText("Loading task…")).toBeDefined();
    expect(screen.getByRole("region", { name: "Side panel" })).toBeDefined();
  } finally {
    sessionStorage.removeItem(`agent-factory.changes-panel:${running.id}`);
  }
});

/** The padding that makes room for the chat's details, on whatever holds the chat box. */
const detailsRoom = () =>
  screen
    .getByRole("textbox", { name: "Message the agents" })
    .closest('[class*="@container"][class*="transition-[--rail]"]')
    ?.classList.contains("[--rail:1]") ?? false;

it.each([
  { name: "makes room for open details", expected: true },
  { name: "stays centred while the details are hidden", hidden: true, expected: false },
  { name: "stays centred for a listed chat with no details", bare: true, expected: false },
  { name: "stays centred on a narrow screen", narrow: true, expected: false },
])("$name from the moment a chat starts loading", async ({ hidden, bare, narrow, expected }) => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: !narrow,
    addEventListener() {},
    removeEventListener() {},
  }));
  if (hidden) localStorage.setItem("agent-factory.chat-details", "hidden");
  const chat = taskDetail({
    workflow: "conversation",
    ...(!bare && { tla: "DEV", repo: "api", repoSlug: "team/api" }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (bare)
    queryClient.setQueryData(["tasks", "all", "mine"], {
      pages: [{ tasks: [chat] }],
      pageParams: [undefined],
    });
  let arrive = (_: TaskDetailDto) => {};
  vi.stubGlobal("scrollTo", vi.fn());
  renderPage(
    <ComposerDock>
      <TaskPage />
    </ComposerDock>,
    {
      path: "/c/:id",
      route: `/c/${chat.id}`,
      queryClient,
      client: {
        getTask: () => new Promise((resolve) => (arrive = resolve)),
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  expect(screen.getByText("Loading task…")).toBeDefined();
  expect(detailsRoom()).toBe(expected);
  arrive(chat);
  await waitFor(() => expect(screen.queryByText("Loading task…")).toBeNull());
  expect(detailsRoom()).toBe(expected);
});

it("allows stopping and removing queued messages on a historical task without offering edits", async () => {
  const user = userEvent.setup();
  const actOnQueuedMessage = vi.fn(async () => taskDetail({ historyOnly: true }));
  const cancel = vi.fn(async () => taskDetail({ historyOnly: true }));
  openTask(
    { ...running, historyOnly: true },
    {
      actOnQueuedMessage,
      cancel,
      listEvents: async () => ({
        events: [
          {
            type: "message.queued",
            seq: 1,
            taskId: running.id,
            createdAt: running.createdAt,
            payload: { text: "Old request" },
          },
        ],
      }),
    },
  );
  const queued = within(await screen.findByRole("list", { name: "Queued messages" }));
  expect(queued.queryByRole("button", { name: /Steer|Message options/ })).toBeNull();
  await user.click(queued.getByRole("button", { name: "Remove from queue: Old request" }));
  await waitFor(() =>
    expect(actOnQueuedMessage).toHaveBeenCalledWith(running.id, { action: "remove", seq: 1 }),
  );
  await user.click(screen.getByRole("button", { name: "Stop task" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(running.id));
  expect(screen.queryByRole("textbox", { name: "Message the agents" })).toBeNull();
  expect(screen.getByRole("link", { name: "Start a new chat" }).getAttribute("href")).toBe("/");
});
