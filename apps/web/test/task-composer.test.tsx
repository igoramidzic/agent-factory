// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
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
function Destination() {
  return <h1>{useLocation().pathname}</h1>;
}

function setup(
  taskModels?: { available: string[]; default: string; effort?: "low" | "medium" | "high" },
  workspaceEnvironments = true,
) {
  const environment = {
    id: crypto.randomUUID(),
    version: 1,
    name: "Finance",
    profile: "node" as const,
    repositories: [{ tla: "FIN", repo: "ledger" }],
  };
  const client = {
    environments: async () => [environment],
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
    catalog: vi.fn(async () => ({
      ...catalog,
      ...(taskModels && { taskModels }),
      workspaceEnvironments,
      chatWorkspace: true,
      autoSelectAvailable: true as const,
      chatModes: true,
      conversationsAvailable: true,
      executionAvailable: true,
      editingAvailable: true,
    })),
    createTask: vi.fn(async () => taskDetail({ id: "created" })),
  };
  renderPage(
    <Routes>
      <Route path="/" element={<TaskComposer />} />
      <Route path="/c/:id" element={<Destination />} />
    </Routes>,
    { path: "*", client },
  );
  return {
    client,
    user: userEvent.setup(),
    input: screen.getByLabelText("Message"),
  };
}

it("opens the model picker from a slash command before a repository is selected", async () => {
  const { user, input, client } = setup({ available: ["only"], default: "only" });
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
  const { user, input, client } = setup();
  await screen.findByRole("button", { name: "Send message" });
  for (const name of ["Ask", "Plan", "Edit", "Attach context"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.type(input, "Fix the retry logic");
  expect(readDraft(draft)).not.toHaveProperty("intent");
  await chooseEnvironment(user);
  await user.type(input, "{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ turn: { intent: "edit" } }),
  );
  expect(client.createTask).not.toHaveBeenCalled();
});

it("carries an explicit pin into the created chat without saving its prompt", async () => {
  const { user, input } = setup({ available: ["a", "b", "c"], default: "b" });
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await user.click(screen.getByRole("button", { name: "Choose a model" }));
  await user.click(screen.getByRole("option", { name: "B" }));
  await user.keyboard("{Escape}");
  await chooseEnvironment(user);
  await user.type(input, "Help{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(readDraft(draftKey("", "me", "chat"))).toEqual({ text: "", repo: null, pinned: true });
  expect(localStorage.getItem(draft)).toBeNull();
});

it("lets a chat start with light thinking even when only one model is listed", async () => {
  const { user, input, client } = setup({ available: ["only"], default: "only" });
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await screen.findByRole("slider", { name: "Thinking" });
  await user.keyboard("{Home}{Escape}");
  await chooseEnvironment(user);
  await user.type(input, "Explain retries{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ model: "only", effort: "low" }),
  );
  expect(screen.queryByLabelText("About switching models")).toBeNull();
});

async function chooseEnvironment(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Default environment" }));
  await user.click(await screen.findByRole("option", { name: "Finance" }));
}

it("preserves unsent text on an incompatible server without falling back to a task", async () => {
  localStorage.setItem(draft, JSON.stringify({ text: "Keep this", repo: { slug: ledger.slug } }));
  const { client, user, input } = setup(undefined, false);
  await screen.findByText(/Could not load the chat workspace/);
  expect(
    screen.queryByRole("button", { name: /Choose repository|Add repositories|Start task/ }),
  ).toBeNull();
  await user.type(input, "{Enter}");
  expect(readDraft(draft).text).toBe("Keep this");
  expect(client.createTask).not.toHaveBeenCalled();
  expect(client.createConversation).not.toHaveBeenCalled();
});

it("selects a saved environment and retries a failed chat with the same request ID", async () => {
  const { client, user, input } = setup();
  await user.type(input, "Try this");
  expect(client.createConversation).not.toHaveBeenCalled();
  await chooseEnvironment(user);
  client.createConversation.mockRejectedValueOnce(new Error("Try later"));
  await user.type(input, "{Enter}");
  await screen.findByText(/Try later/);
  expect(readDraft(draft).text).toBe("Try this");
  await user.type(input, "{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledTimes(2);
  expect(client.createConversation.mock.calls[1]).toEqual(client.createConversation.mock.calls[0]);
  expect(localStorage.getItem(draft)).toBeNull();
});

it("rechecks the selected model before submitting", async () => {
  const { client, user, input } = setup({ available: ["a", "b", "c"], default: "b" });
  await chooseEnvironment(user);
  const current = await client.catalog();
  client.catalog.mockResolvedValue({ ...current, taskModels: { available: ["a"], default: "a" } });
  await user.type(input, "Change this{Enter}");
  await screen.findByText(/model is no longer available/);
  expect(client.createConversation).not.toHaveBeenCalled();
  await user.type(input, "{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(expect.objectContaining({ model: "a" }));
});

it("slides through the recommended set, then through one chosen model's thinking", async () => {
  const { user, client, input } = setup({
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

  await chooseEnvironment(user);
  await user.type(input, "Change exports");
  await user.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ model: "hydrogen-1", effort: "high" }),
  );
});

it("returns to the recommended default from the model list", async () => {
  localStorage.setItem(
    draft,
    JSON.stringify({ text: "", repo: null, model: "argon-3", effort: "low", pinned: true }),
  );
  const { user } = setup({ available: ["hydrogen-1", "neon-2", "argon-3"], default: "neon-2" });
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

it.each([
  "Add a unit test to ledger, where ever you think is best.",
  "Add a unit test to a file you think deserves it iin ledger",
])("delegates repository selection to the service for %s", async (text) => {
  const { user, input, client } = setup();
  await screen.findByRole("button", { name: "Send message" });
  await user.type(input, text + "{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: text, turn: { intent: "ask", autoSelect: true } }),
  );
});
