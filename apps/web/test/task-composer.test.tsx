// @vitest-environment jsdom
import type { CatalogResponse } from "@af/core/api-contract";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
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
  projects = true,
  executionAvailable = true,
  unisolatedCommands = false,
) {
  const project = {
    id: crypto.randomUUID(),
    version: 1,
    name: "Finance",
    profile: "node" as const,
    repositories: [{ tla: "FIN", repo: "ledger" }],
  };
  const client = {
    cancel: vi.fn(async () => taskDetail({ id: "chat", status: "cancelled" })),
    projects: async () => [project],
    repositoryFiles: vi.fn(async () => ({
      paths: ["src/account.ts", "lib/account.ts", "src/validation.ts", "docs/Design notes.md"],
      truncated: false,
    })),
    createConversation: vi.fn(async () => taskDetail({ id: "chat", workflow: "conversation" })),
    catalog: vi.fn(async () => ({
      ...catalog,
      ...(taskModels && { taskModels }),
      workspaceEnvironments: true,
      ...(projects && { projects: true as const }),
      chatWorkspace: true,
      autoSelectAvailable: true as const,
      chatModes: true,
      conversationsAvailable: true,
      executionAvailable,
      ...(unisolatedCommands && { unisolatedCommands: true as const }),
      editingAvailable: true,
    })),
    createTask: vi.fn(async () => taskDetail({ id: "created" })),
  };
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<Destination />} />
      </Routes>
    </ComposerDock>,
    { path: "*", client },
  );
  return {
    client,
    user: userEvent.setup(),
    input: screen.getByLabelText("Message"),
  };
}

it("says when chat commands run inside the service", async () => {
  setup(undefined, true, true, true);
  await screen.findByText(
    "Commands run inside the service and can access its files, credentials and network. Only use trusted code.",
  );
});

it("shows no command notice when chats run commands in their own container", async () => {
  const { client } = setup();
  await vi.waitFor(() => expect(client.catalog).toHaveBeenCalled());
  await screen.findByRole("group", { name: "Chat setup" });
  expect(screen.queryByText(/run inside the service/)).toBeNull();
});

it("requests an edit turn when a project supports drafts without commands", async () => {
  const { client, user, input } = setup(undefined, true, false);
  await chooseProject(user);
  await user.type(input, "Update the README{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ turn: { intent: "edit" } }),
  );
});

it("offers to stop a new chat at once, and stops it once it exists", async () => {
  const { client, user, input } = setup();
  let arrive!: () => void;
  client.createConversation.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (arrive = resolve));
    return taskDetail({ id: "chat", workflow: "conversation" });
  });
  await vi.waitFor(() => expect(client.catalog).toHaveBeenCalled());
  await screen.findByRole("group", { name: "Chat setup" });
  await user.type(input, "Hello{Enter}");
  await user.click(await screen.findByRole("button", { name: "Stop task" }));
  expect(client.cancel).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(arrive).toBeTruthy());
  arrive();
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.cancel).toHaveBeenCalledWith("chat");
});

it("filters @ paths in place, inserts multiple references and sends only the finished prompt", async () => {
  const { user, input, client } = setup();
  await chooseProject(user);
  await user.type(input, "Compare dev@example.com with ");
  expect(client.repositoryFiles).not.toHaveBeenCalled();
  await user.keyboard("@");
  const list = await screen.findByRole("listbox", { name: "File suggestions" });
  expect(client.repositoryFiles).not.toHaveBeenCalled();
  const files = within(list).getByRole("group", { name: "Files" });
  within(files).getByText("Type to search files");
  expect(within(files).queryByRole("option")).toBeNull();
  await user.keyboard("ACCO");
  expect(await within(files).findAllByRole("option")).toHaveLength(2);
  await user.keyboard("{ArrowDown}");
  expect(within(list).getByRole("option", { selected: true }).textContent).toContain("lib");
  await user.keyboard("{Enter}");
  const editor = screen.getByRole("textbox", { name: "Message" });
  expect(within(editor).getByTitle("lib/account.ts").textContent).toBe("account.ts");
  expect(document.activeElement).toBe(editor);
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.keyboard("and @src/v");
  await user.click(await screen.findByRole("option", { name: /validation.ts/ }));
  expect(document.activeElement).toBe(editor);
  await user.keyboard("using @notes");
  await screen.findByRole("option", { name: /Design notes/ });
  await user.tab();
  await user.keyboard("please");
  const prompt =
    'Compare dev@example.com with @"lib/account.ts" and @"src/validation.ts" using @"docs/Design notes.md" please';
  expect(editor.textContent).toBe(
    "Compare dev@example.com with account.ts and validation.ts using Design notes.md please",
  );
  expect(within(editor).getByTitle("docs/Design notes.md").getAttribute("contenteditable")).toBe(
    "false",
  );
  expect(readDraft(draft).text).toBe(prompt);
  expect(client.repositoryFiles).toHaveBeenCalledWith({ tla: "FIN", repo: "ledger" });
  expect(client.createConversation).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(expect.objectContaining({ prompt }));
});

it("keeps an inserted file intact when typing directly before its icon", async () => {
  const { user, input } = setup();
  await chooseProject(user);
  await user.type(input, "@vali");
  await screen.findByRole("option", { name: /validation.ts/ });
  await user.keyboard("{Enter}");
  const editor = screen.getByRole("textbox", { name: "Message" });
  window.getSelection()!.collapse(editor, 0);
  await user.keyboard("a");
  expect(within(editor).getByTitle("src/validation.ts").textContent).toBe("validation.ts");
  await user.keyboard("udit ");
  expect(readDraft(draft).text).toBe('audit @"src/validation.ts" ');
  expect(editor.textContent).toBe("audit validation.ts ");
});

it("discards the browser's placeholder break after deleting text before a file", async () => {
  localStorage.setItem(draft, JSON.stringify({ text: 'a@"app/Dockerfile" ' }));
  setup();
  const chip = await screen.findByTitle("app/Dockerfile");
  const editor = screen.getByRole("textbox", { name: "Message" });
  chip.previousSibling!.replaceWith(document.createElement("br"));
  window.getSelection()!.collapse(editor, 0);
  fireEvent.input(editor, { inputType: "deleteContentBackward" });
  expect(editor.querySelector("br")).toBeNull();
  expect(readDraft(draft).text).toBe('@"app/Dockerfile" ');
});

it("keeps intentional newlines and accepts typing on the line before a chip", async () => {
  localStorage.setItem(draft, JSON.stringify({ text: 'Read\n@"app/Dockerfile" ' }));
  const { user } = setup();
  await screen.findByTitle("app/Dockerfile");
  const editor = screen.getByRole("textbox", { name: "Message" });
  window.getSelection()!.collapse(editor, 1);
  fireEvent(
    editor,
    new InputEvent("beforeinput", { inputType: "insertText", data: "a", cancelable: true }),
  );
  expect(readDraft(draft).text).toBe('Read\na@"app/Dockerfile" ');
  await user.keyboard("{Backspace}next");
  expect(readDraft(draft).text).toBe('Read\nnext@"app/Dockerfile" ');
});

it("removes one selected file and its space per Backspace and keeps typing at that position", async () => {
  const { user, input, client } = setup();
  await chooseProject(user);
  await user.type(input, "Read @vali");
  await screen.findByRole("option", { name: /validation.ts/ });
  await user.keyboard("{Enter}@notes{Enter}");
  expect(screen.getByTitle("docs/Design notes.md").textContent).toBe("Design notes.md");
  await user.keyboard("{Backspace}");
  expect(readDraft(draft).text).toBe('Read @"src/validation.ts" ');
  expect(screen.queryByTitle("docs/Design notes.md")).toBeNull();
  await user.keyboard("{Backspace}instead");
  expect(readDraft(draft).text).toBe("Read instead");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  expect(client.createConversation).not.toHaveBeenCalled();
});

it.each(["Meta", "Control"])(
  "restores deleted files with %s+Z and supports redo and continued typing",
  async (modifier) => {
    const { user, input, client } = setup();
    await chooseProject(user);
    await user.type(input, "Check @vali");
    await screen.findByRole("option", { name: /validation.ts/ });
    const undo = "{" + modifier + ">}z{/" + modifier + "}";
    const redo = "{Shift>}" + undo + "{/Shift}";
    await user.keyboard("{Enter}@notes{Enter}{Backspace}{Backspace}");
    expect(readDraft(draft).text).toBe("Check ");
    await user.keyboard(undo + undo);
    expect(readDraft(draft).text).toBe('Check @"src/validation.ts" @"docs/Design notes.md" ');
    expect(screen.getByTitle("docs/Design notes.md").textContent).toBe("Design notes.md");
    await user.keyboard(redo);
    expect(readDraft(draft).text).toBe('Check @"src/validation.ts" ');
    await user.keyboard(undo + "in order");
    expect(readDraft(draft).text).toBe(
      'Check @"src/validation.ts" @"docs/Design notes.md" in order',
    );
    await user.keyboard(undo);
    expect(readDraft(draft).text).toBe('Check @"src/validation.ts" @"docs/Design notes.md" ');
    expect(client.createConversation).not.toHaveBeenCalled();
  },
);

it("restores a lone file after clearing the prompt and keeps its full path on copy", async () => {
  const { user, input } = setup();
  await chooseProject(user);
  await user.type(input, "@notes");
  await screen.findByRole("option", { name: /Design notes/ });
  await user.keyboard("{Enter}{Backspace}");
  expect(readDraft(draft).text).toBe("");
  await user.keyboard("{Control>}z{/Control}");
  expect(screen.getByTitle("docs/Design notes.md").textContent).toBe("Design notes.md");
  await user.keyboard("{Control>}a{/Control}");
  expect((await user.copy())?.getData("text/plain")).toBe('@"docs/Design notes.md" ');
  await user.cut();
  expect(readDraft(draft).text).toBe("");
  await user.keyboard("{Meta>}z{/Meta}{Shift>}{Enter}{/Shift}");
  await user.paste("check the file");
  expect(readDraft(draft).text).toBe('@"docs/Design notes.md" \ncheck the file');
});

it("handles a mobile Backspace without a key event and deletes forward before a chip", async () => {
  localStorage.setItem(draft, JSON.stringify({ text: 'Read @"app/Dockerfile" ' }));
  const { user } = setup();
  await screen.findByTitle("app/Dockerfile");
  const editor = screen.getByRole("textbox", { name: "Message" });
  fireEvent(
    editor,
    new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true }),
  );
  expect(readDraft(draft).text).toBe("Read ");
  await user.keyboard("{Control>}z{/Control}");
  const restored = screen.getByRole("textbox", { name: "Message" });
  window.getSelection()!.collapse(restored, 1);
  await user.keyboard("{Delete}instead");
  expect(readDraft(draft).text).toBe("Read instead");
});

it("restores a file chip from a draft and removes it without deleting surrounding text", async () => {
  localStorage.setItem(draft, JSON.stringify({ text: 'Compare @"team/app/Dockerfile" now' }));
  const { user, client } = setup();
  await screen.findByTitle("team/app/Dockerfile");
  expect(client.repositoryFiles).not.toHaveBeenCalled();
  await user.keyboard("{ArrowLeft>3}{Backspace}this ");
  expect(readDraft(draft).text).toBe("Compare this now");
});

it("keeps the suffix and restores the caret after inserting in the middle of a prompt", async () => {
  const { user, input, client } = setup();
  await chooseProject(user);
  await user.type(input, "Check before merging");
  await user.keyboard("{Home}{ArrowRight>6}@vali");
  await screen.findByRole("option", { name: /validation.ts/ });
  expect(client.repositoryFiles).toHaveBeenCalledTimes(1);
  await user.keyboard("{Enter}carefully ");
  expect(readDraft(draft).text).toBe('Check @"src/validation.ts" carefully before merging');
  const editor = screen.getByRole("textbox", { name: "Message" });
  window.getSelection()!.collapse(editor, editor.childNodes.length);
  await user.keyboard(" @no-such-file");
  await screen.findByText("No matching files");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(readDraft(draft).text).toBe(
    'Check @"src/validation.ts" carefully before merging @no-such-file',
  );
  expect(client.createConversation).not.toHaveBeenCalled();
});

it("qualifies a mention without a project without changing the working repository", async () => {
  const { user, input, client } = setup();
  await screen.findByRole("button", { name: "No project" });
  await user.type(input, "@validation");
  await user.click(await screen.findByRole("button", { name: "Insert" }));
  expect(readDraft(draft).text).toBe('@"FIN/ledger/src/validation.ts" ');
  expect(readDraft(draft).repo).toBeNull();
  await user.keyboard("looks odd{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: '@"FIN/ledger/src/validation.ts" looks odd',
      turn: { intent: "ask", autoSelect: true },
    }),
  );
});

it("shows the owner and repo without the provider and joins paths with one slash", async () => {
  const user = userEvent.setup();
  const repositoryFiles = vi.fn(async () => ({
    paths: ["README.md", "docs/README.md"],
    truncated: false,
  }));
  const repo = { ...ledger, name: "team/ledger", scmProvider: "github" as const };
  renderPage(<TaskComposer />, {
    client: {
      catalog: async () => ({
        tlas: [{ ...catalog.tlas[0]!, key: "github", repos: [repo] }],
        workspaceEnvironments: true,
        chatWorkspace: true,
        projects: true,
      }),
      repositoryFiles,
    },
  });
  await screen.findByRole("button", { name: "No project" });
  const input = screen.getByRole("textbox", { name: "Message" });
  await user.type(input, "@");
  await screen.findByText("Type to search files");
  expect(repositoryFiles).not.toHaveBeenCalled();
  await user.keyboard("r");
  await screen.findByRole("option", { name: "README.md team/ledger" });
  await user.keyboard("{Backspace}");
  await screen.findByText("Type to search files");
  expect(screen.queryByRole("option")).toBeNull();
  await user.keyboard("docs");
  await user.click(await screen.findByRole("option", { name: "README.md team/ledger/docs" }));
  expect(repositoryFiles).toHaveBeenCalledExactlyOnceWith({ tla: "github", repo: "team/ledger" });
  await user.keyboard("please");
  expect(screen.getByTitle("team/ledger/docs/README.md").textContent).toBe("README.md");
  expect(readDraft(draft).text).toBe('@"team/ledger/docs/README.md" please');
});

it("offers files from each repository in a small catalog and prioritizes exact names", async () => {
  const user = userEvent.setup();
  const repos = Array.from({ length: 6 }, (_, i) => ({
    ...ledger,
    name: "app-" + i,
    slug: "team/app-" + i,
  }));
  const paths = Array.from({ length: 55 }, (_, i) => "src/test.tsx." + i);
  renderPage(<TaskComposer />, {
    client: {
      catalog: async () => ({
        tlas: [{ ...catalog.tlas[0]!, repos }],
        workspaceEnvironments: true,
        chatWorkspace: true,
        projects: true,
      }),
      repositoryFiles: async () => ({ paths: [...paths, "test.ts"], truncated: false }),
    },
  });
  await screen.findByRole("button", { name: "No project" });
  const input = screen.getByRole("textbox", { name: "Message" });
  await user.type(input, "@t");
  await screen.findByRole("option", { name: "test.tsx.0 FIN/app-5/src" });
  expect(screen.getAllByRole("option")).toHaveLength(50);
  await user.keyboard("est.ts{ArrowDown}{Enter}");
  expect(readDraft(draft).text).toBe('@"FIN/app-1/test.ts" ');
});

it("narrows a large catalog to one repository before searching nested file names", async () => {
  const user = userEvent.setup();
  const repositoryFiles = vi.fn(async () => ({
    paths: ["src/account.ts", "other.ts"],
    truncated: true,
  }));
  const repos = Array.from({ length: 12 }, (_, i) => ({
    ...ledger,
    name: "app-" + i,
    slug: "team/app-" + i,
  }));
  renderPage(<TaskComposer />, {
    client: {
      catalog: async () => ({
        tlas: [{ ...catalog.tlas[0]!, repos }],
        workspaceEnvironments: true,
        chatWorkspace: true,
        projects: true,
      }),
      repositoryFiles,
    },
  });
  await screen.findByRole("button", { name: "No project" });
  const input = screen.getByRole("textbox", { name: "Message" });
  await user.type(input, "See @app-4");
  const group = await screen.findByRole("group", { name: "Repositories" });
  within(group).getByRole("option", { name: /app-4/ });
  expect(repositoryFiles).not.toHaveBeenCalled();
  await user.keyboard("{Enter}acc");
  await screen.findByText("Only part of the file list is available.");
  expect(repositoryFiles).toHaveBeenCalledExactlyOnceWith({ tla: "FIN", repo: "app-4" });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Enter}here");
  expect(readDraft(draft).text).toBe('See @"FIN/app-4/src/account.ts" here');
});

it("keeps the draft and prevents accidental sends while files load or fail", async () => {
  const { user, input, client } = setup();
  let fail!: (error: Error) => void;
  client.repositoryFiles.mockReturnValueOnce(
    new Promise<never>((_, reject) => {
      fail = reject;
    }),
  );
  await chooseProject(user);
  await user.type(input, "Explain @auth{Enter}");
  await screen.findByText("Loading files…");
  fail(new Error("provider detail"));
  await screen.findByText(/Could not load files/);
  expect(screen.queryByText(/provider detail/)).toBeNull();
  await user.keyboard("{Escape}");
  expect(input).toHaveProperty("value", "Explain @auth");
  expect(client.createConversation).not.toHaveBeenCalled();
});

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

it("uses a single text input for questions and changes without requiring a mode", async () => {
  const { user, input, client } = setup();
  await screen.findByRole("button", { name: "Send message" });
  for (const name of ["Ask", "Plan", "Edit", "Attach context"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.type(input, "Fix the retry logic");
  expect(readDraft(draft)).not.toHaveProperty("intent");
  await chooseProject(user);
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
  await chooseProject(user);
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
  await chooseProject(user);
  await user.type(input, "Explain retries{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ model: "only", effort: "low" }),
  );
  expect(screen.queryByLabelText("About switching models")).toBeNull();
});

it("starts a chat in plan mode, which /plan switches", async () => {
  const { user, input, client } = setup();
  await screen.findByRole("button", { name: "No project" });
  const mode = () => screen.queryByRole("button", { name: "Plan" });
  const field = () => screen.getByRole("textbox", { name: "Message" });
  await user.type(input, "/plan{Enter}{Enter}");
  expect(client.createConversation).not.toHaveBeenCalled();
  expect(mode()?.ariaPressed).toBe("true");
  expect(readDraft(draft)).toMatchObject({ text: "", planning: true });
  // The same command turns it off, and so does its name under the box.
  await user.type(field(), "/plan{Enter}");
  expect(mode()).toBeNull();
  await user.type(field(), "/plan{Enter}{Enter}");
  await user.type(field(), "/plan reject empty emails");
  await user.click(mode()!);
  expect(readDraft(draft)).toMatchObject({ text: "reject empty emails" });
  expect(mode()).toBeNull();
  await user.clear(field());
  // Tab fills in a command that takes words, and it stays in the message.
  await user.type(field(), "/pla{Tab}");
  expect(readDraft(draft).text).toBe("/plan ");
  expect(mode()).toBeNull();
  await user.keyboard("an email check{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: "/plan an email check",
      turn: { intent: "ask", planning: true, autoSelect: true },
    }),
  );
  expect(localStorage.getItem(draft)).toBeNull();
});

async function chooseProject(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "No project" }));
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

it("selects a project and retries a failed chat with the same request ID", async () => {
  const { client, user, input } = setup();
  await user.type(input, "Try this");
  expect(client.createConversation).not.toHaveBeenCalled();
  await chooseProject(user);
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
  await chooseProject(user);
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

  await chooseProject(user);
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

it("keeps the setup card in place while the workspace and the project load", async () => {
  const project = {
    id: crypto.randomUUID(),
    version: 1,
    name: "Finance",
    profile: "node" as const,
    repositories: [{ tla: "FIN", repo: "ledger" }],
  };
  const repo = { slug: "team/ledger", ref: { tla: "FIN", repo: "ledger" } };
  localStorage.setItem(draft, JSON.stringify({ text: "Hello", repo, project: project.id }));
  let catalogArrives!: (value: CatalogResponse) => void;
  let listArrives!: (value: (typeof project)[]) => void;
  const projects = vi.fn(
    () => new Promise<(typeof project)[]>((resolve) => (listArrives = resolve)),
  );
  renderPage(
    <ComposerDock>
      <TaskComposer />
    </ComposerDock>,
    {
      path: "*",
      client: { catalog: () => new Promise((resolve) => (catalogArrives = resolve)), projects },
    },
  );
  const card = screen.getByRole("group", { name: "Chat setup" });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  within(card).getByRole("button", { name: "Project, loading" });

  catalogArrives({
    ...catalog,
    workspaceEnvironments: true,
    projects: true,
    chatWorkspace: true,
    conversationsAvailable: true,
    executionAvailable: true,
    editingAvailable: true,
  });
  await vi.waitFor(() => expect(projects).toHaveBeenCalled());
  within(card).getByRole("button", { name: "Project, loading" });
  expect(screen.queryByRole("status")).toBeNull();
  expect(send.disabled).toBe(true);

  listArrives([project]);
  await within(card).findByRole("button", { name: "Project, Finance" });
  expect(send.disabled).toBe(false);
});
