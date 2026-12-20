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
  await screen.findByText("Branch · topic");
  await user.click(await screen.findByRole("button", { name: "Implement this plan" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage).toHaveBeenCalledWith(task.id, {
    text: "Implement plan 2 in my draft.",
    turn: { intent: "edit", approvedPlanId: plan.id },
    requestId: expect.any(String) as string,
  });
});
it("keeps the text draft while switching intents and sends an excerpt on revision", async () => {
  const { sendMessage, user } = setup();
  await user.click(await screen.findByRole("button", { name: "Ask" }));
  await user.type(input(), "Check failure");
  await user.click(button("Revise plan"));
  expect(document.activeElement).toBe(input());
  expect(input()).toHaveProperty("value", "Check failure");
  expect(button("Implement this plan")).toHaveProperty("disabled", true);
  await user.click(button("Attach context"));
  await user.click(button("Paste text"));
  await user.type(screen.getByLabelText(/Error or excerpt/), "ECONNREFUSED");
  await user.click(button("Attach to message"));
  await user.click(button("Remove attachment"));
  await user.click(button("Attach context"));
  await user.click(button("Paste text"));
  await user.type(screen.getByLabelText(/Error or excerpt/), "ETIMEDOUT");
  await user.click(button("Attach to message"));
  expect(JSON.stringify(localStorage)).not.toContain("ETIMEDOUT");
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({
    text: "Check failure",
    turn: { intent: "plan", attachment: { kind: "excerpt", text: "ETIMEDOUT" } },
  });
});
it("shows unavailable screenshot input, limits permissions and hides stale plan actions", async () => {
  const { user } = setup({
    turns: 4,
    chat: { ...chat, images: false, edit: false, execute: false },
  });
  await user.click(await screen.findByRole("button", { name: "Attach context" }));
  await user.click(button("Screenshot"));
  expect(screen.getByText(/unavailable for this model/)).toBeDefined();
  expect(button("Attach to message")).toHaveProperty("disabled", true);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  for (const name of ["Edit", "Run checks", "Implement this plan", "Revise plan"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});
it("previews a sanitized screenshot and requires a review before sending it", async () => {
  const { user, sendMessage } = setup({ chat: { ...chat, edit: false } });
  const bitmap = { width: 640, height: 480, close: vi.fn() };
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => bitmap),
  );
  const drawImage = vi.fn();
  const png = "a".repeat(64);
  const canvas = HTMLCanvasElement.prototype;
  const context = vi
    .spyOn(canvas, "getContext")
    .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const url = vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64," + png);
  try {
    await user.click(await screen.findByRole("button", { name: "Run checks" }));
    await user.click(button("Attach context"));
    await user.click(button("Screenshot"));
    await user.upload(
      screen.getByLabelText(/PNG or JPEG/),
      new File(["data"], "shot.jpg", { type: "image/jpeg" }),
    );
    await screen.findByAltText("Screenshot preview");
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 640, 480);
    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(button("Attach to message")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("checkbox"));
    await user.click(button("Attach to message"));
    await user.type(input(), "Run the failing check{Enter}");
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[1]?.turn).toEqual({
      intent: "edit",
      attachment: { kind: "screenshot", png, reviewed: true },
    });
  } finally {
    context.mockRestore();
    url.mockRestore();
  }
});
it("keeps steering in the active mode, stops and resumes without an approval", async () => {
  const { user, cancel, sendMessage } = setup({ status: "running" });
  await screen.findByText(/Send guidance/);
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  await user.type(input(), "Skip the third option{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]?.turn).toEqual({ intent: "plan" });
  await user.click(await screen.findByRole("button", { name: "Stop task" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  await user.click(await screen.findByRole("button", { name: "Resume task" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[1]?.turn).toEqual({ intent: "plan" });
});
