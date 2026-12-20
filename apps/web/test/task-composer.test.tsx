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
  taskModels?: { available: string[]; default: string; effort?: "low" | "medium" | "high" },
  chat = false,
  editing = false,
  chatModes = false,
) {
  const client = {
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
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
    catalog: vi.fn(async () => ({
      ...catalog,
      ...(taskModels && { taskModels }),
      ...(chat && { conversationsAvailable: true, chatModes }),
      ...(editing && { executionAvailable: true, editingAvailable: true }),
    })),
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
  return {
    client,
    user: userEvent.setup(),
    input: screen.getByLabelText(/Describe a task|Message/),
  };
}

it("opens the model picker from a slash command before a repository is selected", async () => {
  const { user, input, client } = setup([], { available: ["only"], default: "only" }, true);
  await screen.findByRole("button", { name: "Task model" });
  await user.type(input, "/");
  expect(screen.queryByRole("option", { name: /archive/i })).toBeNull();
  expect(screen.queryByRole("option", { name: /boxes/i })).toBeNull();
  expect(screen.queryByRole("option", { name: /^tasks / })).toBeNull();
  await user.keyboard("think");
  expect(screen.getByRole("option", { name: /^model / })).toBeDefined();
  await user.clear(input);
  await user.keyboard("/mod{Enter}");
  await screen.findByRole("slider", { name: "Thinking" });
  expect(input).toHaveProperty("value", "");
  expect(readDraft(draft).text).toBe("");
  expect(client.createConversation).not.toHaveBeenCalled();
});

it("uses a single text input for questions and changes without modes or attachments", async () => {
  const { user, input, client } = setup([], undefined, true, true, true);
  await screen.findByRole("button", { name: "Send message" });
  for (const name of ["Ask", "Plan", "Edit", "Attach context"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.type(input, "Fix the retry logic");
  expect(readDraft(draft)).not.toHaveProperty("intent");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await user.click(
    within(await screen.findByRole("group", { name: "Recently used" })).getByRole("option"),
  );
  await user.type(input, "{Enter}");
  await screen.findByRole("heading", { name: "/tasks/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ turn: { intent: "edit" } }),
  );
  expect(client.createTask).not.toHaveBeenCalled();
});

it("carries an explicit pin into the created chat without saving its prompt", async () => {
  const { user, input } = setup([], { available: ["a", "b", "c"], default: "b" }, true);
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await user.click(screen.getByRole("button", { name: "Choose a model" }));
  await user.click(screen.getByRole("option", { name: "B" }));
  await user.keyboard("{Escape}");
  await chooseRecent(user);
  await user.type(input, "Help{Enter}");
  await screen.findByRole("heading", { name: "/tasks/chat" });
  expect(readDraft(draftKey("", "me", "chat"))).toEqual({ text: "", repo: null, pinned: true });
  expect(localStorage.getItem(draft)).toBeNull();
});

it("lets a chat start with light thinking even when only one model is listed", async () => {
  const { user, input, client } = setup([], { available: ["only"], default: "only" }, true);
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await screen.findByRole("slider", { name: "Thinking" });
  await user.keyboard("{Home}{Escape}");
  await chooseRecent(user);
  await user.type(input, "Explain retries{Enter}");
  await screen.findByRole("heading", { name: "/tasks/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ model: "only", effort: "low" }),
  );
  expect(screen.queryByLabelText("About switching models")).toBeNull();
});

it("retains an unsent message if the server stops offering chat", async () => {
  localStorage.setItem(
    draft,
    JSON.stringify({ text: "Ask a question", conversation: true, repo: { slug: ledger.slug } }),
  );
  const { user, input, client } = setup();
  await screen.findByText(/Chat is unavailable/);
  await user.type(input, "{Enter}");
  expect(client.createTask).not.toHaveBeenCalled();
  expect(readDraft(draft).text).toEqual("Ask a question");
  await user.clear(input);
  await screen.findByText(/can publish changes automatically/);
});

it("uses chat on older chat servers even when editing is unavailable", async () => {
  const { client, user, input } = setup([], undefined, true);
  await screen.findByRole("button", { name: "Send message" });
  await user.type(input, "Explain backoff");
  expect(readDraft(draft).conversation).toBe(true);
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await user.click(
    within(await screen.findByRole("group", { name: "Recently used" })).getByRole("option"),
  );
  await user.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { name: "/tasks/chat" });
  expect(client.createTask).not.toHaveBeenCalled();
  expect(client.createConversation).toHaveBeenCalledWith({
    prompt: "Explain backoff",
    repo: "ledger",
    tla: "FIN",
    requestId: expect.any(String) as string,
  });
});

it("shows the configured default and sends the chosen model with the task", async () => {
  const { user, client, input } = setup([], {
    available: ["gemini-a", "claude-b"],
    default: "claude-b",
  });
  const picker = await screen.findByRole("combobox", { name: "Task model" });
  expect(picker.textContent).toContain("Claude B");
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "Gemini A" }));
  await user.type(input, "Change exports");
  expect(readDraft(draft).model).toBe("gemini-a");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const recent = await screen.findByRole("group", { name: "Recently used" });
  await user.click(within(recent).getByRole("option"));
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
  await user.click(await screen.findByRole("option", { name: "Claude B" }));
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await user.click(await screen.findByRole("option", { name: /^ledger/ }));
  client.catalog.mockResolvedValue({
    ...catalog,
    taskModels: { available: ["gemini-a"], default: "gemini-a" },
  });
  await user.type(input, "Update docs{Enter}");
  await screen.findByText(/model is no longer available/);
  expect(client.createTask).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Task model").textContent).toContain("Gemini A");
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(client.createTask).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-a" }));
});

async function chooseRecent(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const recent = await screen.findByRole("group", { name: "Recently used" });
  await user.click(within(recent).getByRole("option"));
}

it("shows a lone model as text and sends it without a choice to make", async () => {
  const { user, client, input } = setup([], {
    available: ["vertex:gemini-3-pro"],
    default: "vertex:gemini-3-pro",
  });
  const label = await screen.findByLabelText("Task model");
  expect(label.textContent).toBe("Gemini 3 Pro");
  expect(screen.queryByRole("combobox", { name: "Task model" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Task model" })).toBeNull();
  await user.type(input, "Change exports");
  await chooseRecent(user);
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(JSON.stringify(client.createTask.mock.calls)).not.toContain("effort");
  expect(client.createTask).toHaveBeenCalledWith(
    expect.objectContaining({ model: "vertex:gemini-3-pro" }),
  );
});

it("slides through the recommended set, then through one chosen model's thinking", async () => {
  const { user, client, input } = setup([], {
    available: ["hydrogen-1", "neon-2", "argon-3"],
    default: "neon-2",
    effort: "medium",
  });
  const picker = await screen.findByRole("button", { name: "Task model" });
  expect(picker.textContent).toBe("Neon 2Medium");
  await user.click(picker);
  const slider = await screen.findByRole("slider", { name: "Model and thinking" });
  expect(slider.getAttribute("aria-valuetext")).toBe("Neon 2, Medium");
  expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull();
  slider.focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(slider.getAttribute("aria-valuetext")).toBe("Argon 3, Light");
  expect(readDraft(draft)).toMatchObject({ model: "argon-3", effort: "low" });
  await user.click(screen.getByRole("button", { name: "Reset to default" }));
  expect(slider.getAttribute("aria-valuetext")).toBe("Neon 2, Medium");
  // The six steps skip some pairs: one below Neon 2 Medium is Hydrogen 1 High.
  await user.keyboard("{ArrowLeft}");
  expect(picker.textContent).toBe("Hydrogen 1High");

  await user.click(screen.getByRole("button", { name: "Choose a model" }));
  const list = screen.getByRole("listbox", { name: "Select model" });
  expect(
    within(list)
      .getByRole("option", { name: /Default/ })
      .getAttribute("aria-selected"),
  ).toBe("true");
  await user.click(within(list).getByRole("option", { name: "Hydrogen 1" }));
  const thinking = screen.getByRole("slider", { name: "Thinking" });
  expect(thinking.getAttribute("aria-valuemax")).toBe("2");
  thinking.focus();
  await user.keyboard("{End}");
  expect(thinking.getAttribute("aria-valuetext")).toBe("Hydrogen 1, High");
  await user.keyboard("{Escape}");
  expect(picker.textContent).toBe("Hydrogen 1High");

  await user.type(input, "Change exports");
  await chooseRecent(user);
  await user.click(screen.getByRole("button", { name: "Start task" }));
  await screen.findByRole("heading", { name: "/tasks/created" });
  expect(client.createTask).toHaveBeenCalledWith(
    expect.objectContaining({ model: "hydrogen-1", effort: "high" }),
  );
});

it("returns to the recommended default from the model list", async () => {
  localStorage.setItem(
    draft,
    JSON.stringify({ text: "", repo: null, model: "argon-3", effort: "low", pinned: true }),
  );
  const { user } = setup([], { available: ["hydrogen-1", "neon-2", "argon-3"], default: "neon-2" });
  const picker = await screen.findByRole("button", { name: "Task model" });
  expect(picker.textContent).toBe("Argon 3Light");
  await user.click(picker);
  await user.click(await screen.findByRole("button", { name: "Choose a model" }));
  await user.click(screen.getByRole("option", { name: /Default/ }));
  expect(
    screen.getByRole("slider", { name: "Model and thinking" }).getAttribute("aria-valuetext"),
  ).toBe("Neon 2, Medium");
  expect(readDraft(draft)).toMatchObject({ model: "neon-2", effort: "medium" });
  expect(readDraft(draft).pinned).toBeFalsy();
});

it("requires an explicit repository, preserves a failed request and clears it only on success", async () => {
  const { client, user, input } = setup();
  await user.type(input, "  Change{Shift>}{Enter}{/Shift}exports {Enter}");
  expect(screen.getByRole("alert").textContent).toContain("Choose a repository");
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  const search = screen.getByRole("combobox", { name: "Search repositories" });
  await user.type(search, "accounts");
  expect(client.createTask).not.toHaveBeenCalled();
  // The search keeps the focus while the arrows move through the results.
  const recent = await screen.findByRole("group", { name: "Recently used" });
  const ledgerOption = within(recent).getByRole("option");
  await waitFor(() => expect(ledgerOption.getAttribute("aria-selected")).toBe("true"));
  await user.keyboard("{ArrowDown}{ArrowUp}");
  expect(document.activeElement).toBe(search);
  expect(ledgerOption.getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{Enter}");
  expect(client.createTask).not.toHaveBeenCalled();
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
      .getAllByRole("option")
      .map((option) => option.getAttribute("aria-disabled")),
  ).toEqual(["true", "true", "true"]);
  expect(screen.queryByRole("group", { name: "Recently used" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "fresh" }));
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
  await user.click(await screen.findByRole("option", { name: /^ledger/ }));
  client.catalog.mockResolvedValue({
    tlas: [{ ...catalog.tlas[0]!, repos: [{ ...ledger, slug: "other/ledger" }] }],
  });
  await user.type(input, "Update docs{Enter}");
  await screen.findByText(/team\/ledger is unavailable/);
  expect(client.createTask).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Clear repository" }));
  expect(readDraft(draft)).toEqual({ text: "Update docs", repo: null });
});

it("searches the local GitHub account, saves the provider and submits the exact workspace ref", async () => {
  const user = userEvent.setup();
  const item = {
    slug: "me/fresh",
    description: "Calendar",
    canPush: true,
    archived: false,
    defaultBranch: "main",
  };
  const gitlabStatus = vi.fn();
  const addGitHubRepo = vi.fn(async () => ({ tla: "github", repo: "me/fresh" }));
  const createTask = vi.fn(async () => taskDetail({ id: "created" }));
  const githubStatus = vi.fn(async () => ({
    login: "me",
    projects: [item, { ...item, slug: "me/old", archived: true }, { ...item, slug: "me/listed" }],
  }));
  renderPage(
    <Routes>
      <Route path="/" element={<TaskComposer />} />
      <Route path="/tasks/:id" element={<Destination />} />
    </Routes>,
    {
      path: "*",
      session: { gitlabAvailable: false },
      client: {
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({
          githubAvailable: true,
          tlas: [
            {
              ...catalog.tlas[0]!,
              repos: [
                { ...ledger, scmProvider: "github", slug: "https://github.com/me/listed.git" },
              ],
            },
          ],
        }),
        githubStatus,
        addGitHubRepo,
        createTask,
        gitlabStatus,
      },
    },
  );
  expect(githubStatus).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Choose repository" }));
  await screen.findByRole("option", { name: /^fresh/ });
  expect(screen.queryByText(/@me/)).toBeNull();
  expect(gitlabStatus).not.toHaveBeenCalled();
  expect(screen.getAllByRole("option", { name: /listed/ })).toHaveLength(1);
  expect(screen.getByRole("option", { name: /Archived/ }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.type(screen.getByRole("combobox", { name: "Search repositories" }), "fresh");
  expect(screen.queryByText("me/old")).toBeNull();
  await user.click(screen.getByRole("option", { name: /^fresh/ }));
  expect(readDraft(draft).repo).toEqual({ slug: "me/fresh", provider: "github" });
  await user.type(screen.getByLabelText("Describe a task"), "Fix dates{Enter}");
  await screen.findByText("/tasks/created");
  expect(addGitHubRepo).toHaveBeenCalledWith("me/fresh");
  expect(createTask).toHaveBeenCalledWith({ tla: "github", repo: "me/fresh", prompt: "Fix dates" });
});
