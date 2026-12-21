// @vitest-environment jsdom
import { type AgentFactoryClient } from "@af/client/browser";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, vi, it } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs", "data", "sdk", "tools"].map((repo) => ({ repo, tla: "DEV" }));
const catalog = {
  chatWorkspace: true,
  conversationsAvailable: true,
  chatModes: true,
  executionAvailable: true,
  editingAvailable: true,
  tlas: [
    {
      key: "DEV",
      name: "Service",
      description: "",
      repos: refs.map(({ repo: name }) => ({
        name,
        slug: "team/" + name,
        description: "",
        aliases: [],
      })),
    },
  ],
};
const missing = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
function existing(count = 0, running = false) {
  vi.stubGlobal("scrollTo", vi.fn());
  const repos = refs.map((ref) => ({ ...ref, slug: "team/" + ref.repo }));
  const chat = {
    intent: "ask" as const,
    execute: count > 0,
    edit: count > 0,
    images: false,
    repositories: repos.slice(0, count),
    scopeVersion: count,
  };
  const task = taskDetail({
    workflow: "conversation",
    status: running ? "running" : "completed",
    chat,
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => task);
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    session: { gitlabAvailable: false },
    client: {
      getTask: async () => task,
      sendMessage,

      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
    },
  });
  return { sendMessage, id: task.id, user: userEvent.setup() };
}

it.each([0, 1, 2])(
  "hides setup after the first prompt and preserves %i selected repositories",
  async (count) => {
    const { sendMessage, id, user } = existing(count);
    const field = await screen.findByRole("textbox", { name: "Message the agents" });
    for (const name of [
      "Ask",
      "Edit",
      "Plan",
      "Add repositories",
      "1 included repository",
      "2 included repositories",
      "Project",
      "Attach context",
    ])
      missing(name);
    await user.type(field, "What changed?{Enter}");
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(id, {
        text: "What changed?",
        requestId: expect.any(String) as string,
        turn: { intent: count ? "edit" : "ask" },
        ...(count ? { scopeVersion: count } : {}),
      }),
    );
  },
);
