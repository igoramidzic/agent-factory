// @vitest-environment jsdom
import type { AgentFactoryClient, ImplementationPlan } from "@af/client/browser";
import type { TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const plan: ImplementationPlan = {
  version: 2,
  id: crypto.randomUUID(),
  turn: 3,
  sha: "a".repeat(40),
  changes: ["Add retry."],
  files: ["src/auth.ts"],
  tradeoffs: ["May increase latency."],
  tests: ["Check retry counts."],
  questions: [],
};
const chat = { intent: "plan", ref: "topic", execute: true, edit: true, images: true } as const;

function setup(overrides: Partial<TaskDetailDto> = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  const task = taskDetail({
    turns: 3,
    workflow: "conversation",
    status: "completed",
    chat,
    ...overrides,
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => ({
    ...task,
    status: "queued",
  }));
  const cancel = vi.fn<AgentFactoryClient["cancel"]>(async () => ({
    ...task,
    status: "cancelled",
  }));
  renderPage(<TaskPage />, {
    path: "/tasks/:id",
    route: "/tasks/" + task.id,
    client: {
      getTask: async () => task,
      sendMessage,
      cancel,
      listEvents: async () => ({
        events:
          task.status === "completed"
            ? [
                {
                  type: "task.completed",
                  seq: 2,
                  taskId: task.id,
                  createdAt: task.createdAt,
                  payload: { summary: "Add retry.", turn: plan.turn, implementationPlan: plan },
                },
              ]
            : [],
      }),
      async *streamEvents() {
        yield* [];
      },
    },
  });
  return { sendMessage, cancel, user: userEvent.setup(), task };
}
const button = (name: string) => screen.getByRole("button", { name });
const input = () => screen.getByRole("textbox", { name: "Message the agents" });

it("offers approval only for the latest completed plan and posts its exact id once", async () => {
  const { sendMessage, user, task } = setup();
  expect(screen.queryByText("Branch · topic")).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Implement this plan" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage).toHaveBeenCalledWith(task.id, {
    text: "Implement plan 2 in my draft.",
    turn: { intent: "edit", approvedPlanId: plan.id },
    requestId: expect.any(String) as string,
  });
});
it("sends plain follow-ups without requiring a mode or attachment", async () => {
  const { user, sendMessage } = setup();
  const approve = await screen.findByRole("button", { name: "Implement this plan" });
  await user.type(input(), "Check failure");
  expect(approve).toHaveProperty("disabled", true);
  for (const name of ["Ask", "Plan", "Edit", "Attach context", "Revise plan"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "edit" });
});
it("keeps read-only conversations read-only and hides stale approvals", async () => {
  const { user, sendMessage } = setup({ turns: 4, chat: { ...chat, edit: false, execute: false } });
  await screen.findByText("Add retry.");
  expect(screen.queryByRole("button", { name: "Implement this plan" })).toBeNull();
  await user.type(input(), "How does this work?{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "ask" });
});
it("keeps steering in the active mode, stops and resumes without an approval", async () => {
  const { user, cancel, sendMessage } = setup({ status: "running" });
  await screen.findByRole("textbox", { name: "Message the agents" });
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  await user.type(input(), "Skip the third option{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]?.turn).toEqual({ intent: "plan" });
  await user.click(await screen.findByRole("button", { name: "Stop task" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  await user.click(await screen.findByRole("button", { name: "Resume task" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[1]?.turn).toEqual({ intent: "edit" });
});
