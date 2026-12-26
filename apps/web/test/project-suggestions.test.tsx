// @vitest-environment jsdom
import { ApiError } from "@af/client/browser";
import type { ProjectSuggestion, ProjectSuggestions } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { draftKey, readDraft, saveDraft } from "../src/lib/drafts";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const project = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "Checkout",
  version: 1,
  repositories: [{ tla: "PAY", repo: "website" }],
  profile: "auto" as const,
  instructions: "",
};
const suggestion = (n: number, changes: Partial<ProjectSuggestion> = {}): ProjectSuggestion => ({
  id: `5555555${n}-5555-4555-8555-555555555555`,
  action: "fix",
  title: "Suggestion " + n,
  reason: "Reason " + n,
  tla: "PAY",
  repo: "website",
  request: { provider: "github", number: 40 + n, title: "Request", url: "https://code.test/" + n },
  createdAt: "2026-12-25T10:00:00Z",
  ...changes,
});
const list = (
  suggestions: ProjectSuggestion[],
  changes: Partial<ProjectSuggestions> = {},
): ProjectSuggestions => ({
  suggestions,
  checkedAt: "2026-12-25T10:00:00Z",
  checking: false,
  ...changes,
});

function setup({
  answer = list([]),
  chosen = true,
  offered = true,
  repositories = project.repositories,
}: {
  answer?: ProjectSuggestions;
  chosen?: boolean;
  offered?: boolean;
  repositories?: typeof project.repositories;
} = {}) {
  localStorage.clear();
  const saved = { ...project, repositories };
  saveDraft(draftKey("", "me"), {
    text: "Half a thought",
    repo: chosen ? { slug: "acme/website", ref: repositories[0]! } : null,
    ...(chosen && { project: project.id }),
  });
  const client = {
    catalog: async () => ({
      tlas: [
        {
          key: "PAY",
          name: "Payments",
          description: "",
          repos: ["website", "api"].map((name) => ({
            name,
            slug: "acme/" + name,
            description: "",
            aliases: [],
          })),
        },
      ],
      workspaceEnvironments: true,
      projects: true,
      chatWorkspace: true,
      ...(offered && { projectSuggestions: true as const }),
      taskModels: { available: ["first", "second"], default: "second" },
    }),
    projects: async () => [saved],
    projectSuggestions: vi.fn(async () => answer),
    dismissSuggestion: vi.fn(async () => {}),
    startSuggestion: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
    createConversation: vi.fn(),
  };
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<p>The chat</p>} />
      </Routes>
    </ComposerDock>,
    { path: "*", client },
  );
  return { client, user: userEvent.setup() };
}

it("lists what the project's requests need and starts a chat without the draft", async () => {
  const { client, user } = setup({ answer: list([suggestion(1), suggestion(2)]) });
  const rows = within(await screen.findByRole("list", { name: "Suggestions" }));
  expect(client.projectSuggestions).toHaveBeenCalledWith(project.id);
  const link = rows.getByRole("link", { name: "Pull request #41: Request" });
  expect(link.getAttribute("href")).toBe("https://code.test/1");
  expect(link.textContent).toBe("#41");
  await user.click(rows.getByRole("button", { name: "Suggestion 1" }));
  expect(client.startSuggestion).toHaveBeenCalledExactlyOnceWith(project.id, suggestion(1).id, {
    model: "second",
    effort: "medium",
    requestId: expect.any(String) as string,
  });
  expect(client.createConversation).not.toHaveBeenCalled();
  await screen.findByText("The chat");
  expect(readDraft(draftKey("", "me")).text).toBe("Half a thought");
});

it("shows which chat is starting until it is there, and starts no other", async () => {
  const { client, user } = setup({ answer: list([suggestion(1), suggestion(2)]) });
  let started!: () => void;
  client.startSuggestion.mockImplementation(async () => {
    await new Promise<void>((resolve) => (started = resolve));
    return taskDetail({ id: "chat", workflow: "conversation" });
  });
  const rows = within(await screen.findByRole("list", { name: "Suggestions" }));
  await user.click(rows.getByRole("button", { name: "Suggestion 1" }));
  const [first, second] = rows.getAllByRole("listitem");
  expect(within(first!).getByRole("status").textContent).toBe("Starting chat…");
  expect(within(first!).queryByRole("button", { name: /Dismiss/ })).toBeNull();
  expect(within(second!).queryByRole("status")).toBeNull();
  await user.click(within(second!).getByRole("button", { name: "Suggestion 2" }));
  expect(client.startSuggestion).toHaveBeenCalledOnce();
  started();
  await screen.findByText("The chat");
});

it("names the repository in a project with several, and explains after a moment's hover", async () => {
  const gitlab = { ...suggestion(1).request, provider: "gitlab" as const };
  const { user } = setup({
    repositories: [...project.repositories, { tla: "PAY", repo: "api" }],
    answer: list([suggestion(1, { repo: "api", request: gitlab })]),
  });
  const link = await screen.findByRole("link", { name: "Merge request !41: Request" });
  expect(link.textContent).toBe("api !41");
  await user.hover(screen.getByRole("button", { name: "Suggestion 1" }));
  expect(screen.queryByRole("tooltip")).toBeNull();
  const reason = await screen.findByRole("tooltip", {}, { timeout: 3000 });
  expect(reason.textContent).toContain("Reason 1");
});

it("shows a few at first, and takes a dismissed one away at once", async () => {
  const all = [1, 2, 3, 4, 5, 6].map((n) => suggestion(n));
  const { client, user } = setup({ answer: list(all) });
  const rows = within(await screen.findByRole("list", { name: "Suggestions" }));
  expect(rows.getAllByRole("listitem")).toHaveLength(4);
  await user.click(screen.getByRole("button", { name: "Show 2 more" }));
  expect(rows.getAllByRole("listitem")).toHaveLength(6);
  await user.click(rows.getByRole("button", { name: "Dismiss: Suggestion 2" }));
  await vi.waitFor(() => expect(rows.queryByText("Suggestion 2")).toBeNull());
  expect(client.dismissSuggestion).toHaveBeenCalledExactlyOnceWith(project.id, all[1]!.id);
  expect(client.startSuggestion).not.toHaveBeenCalled();
});

it("reads the list again when a chat could not be started, and retries with the same ID", async () => {
  const { client, user } = setup({ answer: list([suggestion(1)]) });
  client.startSuggestion.mockRejectedValue(new ApiError(502, "requests_unavailable", "No answer."));
  const button = await screen.findByRole("button", { name: "Suggestion 1" });
  await user.click(button);
  await vi.waitFor(() => expect(client.projectSuggestions).toHaveBeenCalledTimes(2));
  await user.click(button);
  await vi.waitFor(() => expect(client.startSuggestion).toHaveBeenCalledTimes(2));
  const ids = (
    client.startSuggestion.mock.calls as unknown as [string, string, { requestId: string }][]
  ).map(([, , body]) => body.requestId);
  expect(ids[0]).toBe(ids[1]);
});

it("says that it is checking only until the first look is over", async () => {
  setup({ answer: list([], { checking: true, checkedAt: null }) });
  await screen.findByText("Checking your open requests…");
});

it("shows nothing between looks when nothing needs the person", async () => {
  const { client } = setup({ answer: list([], { checking: true }) });
  await vi.waitFor(() => expect(client.projectSuggestions).toHaveBeenCalled());
  expect(screen.queryByText("Checking your open requests…")).toBeNull();
  expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
});

it.each([
  ["without a project", { chosen: false }],
  ["where the service offers none", { offered: false }],
])("asks for nothing %s", async (_, options) => {
  const { client } = setup({ answer: list([suggestion(1)]), ...options });
  await vi.waitFor(() => expect(screen.getByText(/second/i)).toBeTruthy());
  expect(client.projectSuggestions).not.toHaveBeenCalled();
});
