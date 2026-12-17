// @vitest-environment jsdom
import type { GitLabProjectDto, GitLabStatusResponse } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { TaskComposer } from "../src/components/task-composer";
import { draftKey, readDraft } from "../src/lib/drafts";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const draft = draftKey("", "me");
const ledger = { name: "ledger", slug: "team/ledger", description: "Accounts", aliases: [] };
const catalog = {
  tlas: [{ key: "FIN", name: "Finance", description: "", repos: [ledger] }],
};
function project(slug: string, overrides: Partial<GitLabProjectDto> = {}): GitLabProjectDto {
  return {
    slug,
    description: "",
    url: "https://gitlab.example/" + slug,
    defaultBranch: "main",
    role: "developer",
    archived: false,
    canPush: true,
    state: "available",
    ...overrides,
  };
}

function Destination() {
  return <h1>{useLocation().pathname}</h1>;
}

function setup(
  projects: GitLabProjectDto[] = [],
  taskModels?: { available: string[]; default: string },
) {
  const client = {
    listTasks: async () => ({ tasks: [taskDetail({ tla: "FIN", repo: "ledger" })] }),
    gitlabStatus: async (): Promise<GitLabStatusResponse> => ({
      projects,
      url: "https://gitlab.example",
      hasToken: true,
      account: null,
      token: null,
      problem: null,
      warnings: [],
      repos: [],
      catalogPath: null,
    }),
    catalog: vi.fn(async () => ({ ...catalog, ...(taskModels && { taskModels }) })),
    setGitLabRepo: vi.fn(async () => {}),
    createTask: vi.fn(async () => taskDetail({ id: "created" })),
  };
  renderPage(
    <Routes>
      <Route path="/" element={<TaskComposer />} />
      <Route path="/tasks/:id" element={<Destination />} />
    </Routes>,
    { path: "*", client },
  );
  return { client, user: userEvent.setup(), input: screen.getByLabelText("Describe a task") };
}

it("shows the configured default and sends the chosen model with the task", async () => {
  const { user, client, input } = setup([], {
    available: ["gemini-a", "claude-b"],
    default: "claude-b",
  });
  const picker = await screen.findByRole("combobox", { name: "Task model" });
  expect(picker.textContent).toContain("claude-b");
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "gemini-a" }));
  await user.type(input, "Change exports");
  expect(readDraft(draft).model).toBe("gemini-a");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const recent = await screen.findByRole("group", { name: "Recently used" });
  await user.click(within(recent).getByRole("button"));
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(client.createTask).toHaveBeenCalledWith({
    tla: "FIN",
    repo: "ledger",
    prompt: "Change exports",
    model: "gemini-a",
  });
  expect(localStorage.getItem(draft)).toBeNull();
});

it("refreshes a removed model before submitting the draft", async () => {
  const { client, user, input } = setup([], {
    available: ["gemini-a", "claude-b"],
    default: "gemini-a",
  });
  await user.click(await screen.findByRole("combobox", { name: "Task model" }));
  await user.click(await screen.findByRole("option", { name: "claude-b" }));
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await user.click(await screen.findByRole("button", { name: /team\/ledger/ }));
  client.catalog.mockResolvedValue({
    ...catalog,
    taskModels: { available: ["gemini-a"], default: "gemini-a" },
  });
  await user.type(input, "Update docs{Enter}");
  await screen.findByText(/model is no longer available/);
  expect(client.createTask).not.toHaveBeenCalled();
  expect(screen.getByRole("combobox", { name: "Task model" }).textContent).toContain("gemini-a");
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(client.createTask).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-a" }));
});

it("requires an explicit repository, preserves a failed request and clears it only on success", async () => {
  const { client, user, input } = setup();
  await user.type(input, "  Change{Shift>}{Enter}{/Shift}exports {Enter}");
  expect(screen.getByRole("alert").textContent).toContain("Choose a repository");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const search = screen.getByRole("searchbox");
  await user.type(search, "accounts{Enter}");
  expect(client.createTask).not.toHaveBeenCalled();
  const recent = await screen.findByRole("group", { name: "Recently used" });
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(within(recent).getByRole("button"));
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(input);

  client.createTask.mockRejectedValueOnce(new Error("Queue full"));
  await user.keyboard("{Enter}");
  await screen.findByText("Queue full");
  expect(readDraft(draft)).toMatchObject({
    text: "  Change\nexports ",
    repo: { slug: ledger.slug },
  });
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(client.createTask).toHaveBeenLastCalledWith({
    tla: "FIN",
    repo: "ledger",
    prompt: "Change\nexports",
  });
  expect(client.setGitLabRepo).not.toHaveBeenCalled();
  expect(localStorage.getItem(draft)).toBeNull();
});

it("keeps blocked recent projects out of the picker’s eligible results and adds a new project before submitting", async () => {
  const { client, user, input } = setup([
    project("TEAM/ledger", { canPush: false, role: "reporter" }),
    project("team/old", { archived: true }),
    project("team/blank", { defaultBranch: null }),
    project("team/fresh"),
  ]);
  await user.type(input, "Add release notes");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const blocked = await screen.findByRole("group", { name: "No access to push" });
  expect(
    within(blocked)
      .getAllByRole<HTMLButtonElement>("button")
      .map((b) => b.disabled),
  ).toEqual([true, true, true]);
  expect(screen.queryByRole("group", { name: "Recently used" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "team/fresh" }));
  client.setGitLabRepo.mockImplementationOnce(async () => {
    client.catalog.mockResolvedValue({
      tlas: [{ ...catalog.tlas[0]!, repos: [{ ...ledger, slug: "team/fresh", name: "fresh" }] }],
    });
  });
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await waitFor(() =>
    expect(client.createTask).toHaveBeenCalledWith({
      prompt: "Add release notes",
      tla: "FIN",
      repo: "fresh",
    }),
  );
  expect(client.setGitLabRepo).toHaveBeenCalledWith("team/fresh", true);
});

it("refuses to submit if the selected catalog entry was reassigned", async () => {
  const { client, user, input } = setup();
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await user.click(await screen.findByRole("button", { name: /team\/ledger/ }));
  client.catalog.mockResolvedValue({
    tlas: [{ ...catalog.tlas[0]!, repos: [{ ...ledger, slug: "other/ledger" }] }],
  });
  await user.type(input, "Update docs{Enter}");
  await screen.findByText(/team\/ledger is unavailable/);
  expect(client.createTask).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Clear repository" }));
  expect(readDraft(draft)).toEqual({ text: "Update docs", repo: null });
});
