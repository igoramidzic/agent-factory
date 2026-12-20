// @vitest-environment jsdom
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { JiraBoard, JiraChange } from "@af/core/api-contract";
import JiraPage from "../src/pages/jira";
import { renderPage } from "./render";

function setup(empty = false) {
  const board: JiraBoard = {
    people: [
      { id: "me", name: "Pat", sample: false },
      { id: "other", name: "Chris", sample: true },
    ],
    issues: [
      {
        id: 1,
        revision: 1,
        status: "Ready",
        kind: "Story",
        priority: "Low",
        summary: "Design search",
        assignee: "me",
        reporter: "me",
        label: "Experience",
        description: "Support keyboard shortcuts.",
      },
      {
        id: 2,
        revision: 1,
        status: "New",
        kind: "Task",
        priority: "Medium",
        summary: "Add filters",
        assignee: null,
        reporter: "other",
        label: "",
        description: "",
      },
      {
        id: 3,
        revision: 1,
        status: "In review",
        kind: "Bug",
        priority: "High",
        summary: "Recover drafts",
        assignee: null,
        reporter: "me",
        label: "Workspace",
        description: "",
      },
    ],
    comments: [],
  };
  const changeJira = vi.fn(async (change: JiraChange) => {
    if (change.action === "create") {
      board.issues.push({ id: 4, revision: 1, reporter: "me", ...change.fields });
      return { id: 4 };
    }
    const issue = board.issues.find((i) => i.id === change.id)!;
    if (change.action === "update")
      Object.assign(issue, change.fields, { revision: issue.revision + 1 });
    else
      board.comments.push(
        {
          id: "comment",
          issueId: change.id,
          body: change.body,
          author: "me",
          bot: false,
          createdAt: new Date().toISOString(),
          task: null,
        },
        {
          id: "bot",
          issueId: change.id,
          body: "Queued",
          author: null,
          bot: true,
          createdAt: new Date().toISOString(),
          task: { id: "task", status: "completed", mr: "https://example.org/merge_requests/2" },
        },
      );
    return { id: change.id };
  });
  const jiraBoard = vi.fn(async () => structuredClone(board));
  renderPage(<JiraPage />, {
    client: {
      jiraBoard,
      changeJira,
      listTasks: async () => ({ tasks: [] }),
      gitlabStatus: async ({ search } = {}) => ({
        projects:
          search === "portal"
            ? [
                {
                  slug: "group/sub/portal",
                  description: "",
                  url: "https://gitlab.example/group/sub/portal",
                  defaultBranch: "main",
                  role: "developer",
                  archived: false,
                  canPush: true,
                  state: "available",
                },
              ]
            : [],
        url: "https://gitlab.example",
        hasToken: true,
        account: null,
        token: null,
        problem: null,
        warnings: [],
        repos: [],
        catalogPath: null,
      }),
      catalog: async () => ({
        tlas: empty
          ? []
          : [
              {
                key: "PAY",
                name: "Payments",
                description: "",
                repos: [{ name: "ledger", slug: "org/ledger", aliases: [], description: "" }],
              },
            ],
      }),
    },
  });
  return { user: userEvent.setup(), changeJira };
}
async function choose(user: ReturnType<typeof userEvent.setup>, name: string, option: string) {
  await user.click(await screen.findByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: option }));
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
it("filters the board, moves a card, and brings backlog issues onto the board", async () => {
  const { user, changeJira } = setup();
  await screen.findByText("Design search");
  expect(screen.queryByText("Add filters")).toBeNull();
  await user.click(button("My issues"));
  expect(screen.queryByText("Recover drafts")).toBeNull();
  await user.click(button("Clear"));
  await user.click(button("Unassigned"));
  expect(screen.queryByText("Design search")).toBeNull();
  await user.click(button("Unassigned"));
  await user.click(button("Filter by Pat (you)"));
  await choose(user, "Assignee filter", "Unassigned");
  await choose(user, "Issue type filter", "Bug");
  await choose(user, "Priority filter", "High");
  await user.type(screen.getByRole("searchbox"), "CODI-3");
  expect(screen.getByText("Recover drafts")).toBeTruthy();
  await user.click(button("Clear"));
  const dataTransfer = { setData: vi.fn() };
  const card = button(/Design search/),
    target = screen.getByRole("region", { name: "In progress" });
  fireEvent.dragStart(card, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer, clientX: 50 });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(card);
  await within(target).findByText("Design search");
  expect(changeJira).toHaveBeenCalledWith({
    action: "update",
    id: 1,
    revision: 1,
    fields: { status: "In progress" },
  });
  await user.click(button("Backlog"));
  await choose(user, "Status of CODI-2", "Ready");
  await waitFor(() => expect(changeJira).toHaveBeenCalledTimes(2));
  await user.click(button("Kanban board"));
  await screen.findByText("Add filters");
  await user.click(button("Toggle sidebar"));
  expect(screen.queryByText("My issues")).toBeNull();
});
it("creates an issue, edits it and submits a command with a repository preview and retry-safe nonce", async () => {
  const { user, changeJira } = setup();
  await screen.findByText("Design search");
  await user.click(button("Create"));
  await user.type(screen.getByLabelText("Summary"), "New report");
  await user.type(screen.getByLabelText("Description"), "Return totals.");
  await user.click(button("Create issue"));
  await screen.findByRole("heading", { name: "New report" });
  expect(changeJira).toHaveBeenCalledWith({
    action: "create",
    fields: {
      summary: "New report",
      description: "Return totals.",
      status: "Ready",
      assignee: "me",
      kind: "Task",
      priority: "Medium",
      label: "",
    },
  });
  expect(screen.queryByRole("button", { name: "Edit issue" })).toBeNull();
  await user.click(button("New report"));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Summary" }));
  await user.keyboard("{End} today{Enter}");
  await screen.findByRole("heading", { name: "New report today" });
  expect(changeJira).toHaveBeenLastCalledWith({
    action: "update",
    id: 4,
    revision: 1,
    fields: { summary: "New report today" },
  });
  await user.click(button("Return totals."));
  await user.keyboard("{End}{Enter}Repo: PAY/ledger");
  await user.click(button("Save"));
  await screen.findByRole("button", { name: /Return totals\.\s+Repo: PAY\/ledger/ });
  expect(changeJira).toHaveBeenLastCalledWith({
    action: "update",
    id: 4,
    revision: 2,
    fields: { description: "Return totals.\nRepo: PAY/ledger" },
  });
  await choose(user, "Assignee", "Unassigned");
  await user.click(await screen.findByRole("button", { name: "Assign to me" }));
  await waitFor(() => expect(screen.queryByText("Assign to me")).toBeNull());
  await choose(user, "Status", "In progress");
  await user.type(screen.getByLabelText("Add a comment"), "@cod");
  await user.click(button("@Codi-Integration"));
  await user.click(button("Repository: org/ledger"));
  await user.click(await screen.findByRole("option", { name: "org/ledger" }));
  await screen.findByText(/real Codi Box as Pat in PAY\/ledger/);
  changeJira.mockRejectedValueOnce(new Error("Retry delivery"));
  await user.click(button("Send command"));
  await screen.findByText("Retry delivery");
  const first = changeJira.mock.calls.at(-1)![0];
  expect(first).toMatchObject({
    action: "comment",
    id: 4,
    body: "@Codi-Integration implement this ticket\nRepo: PAY/ledger",
  });
  await user.click(button("Send command"));
  expect(changeJira.mock.calls.at(-1)![0]).toEqual(first);
  expect((await screen.findByRole("link", { name: /View Codi Box/ })).getAttribute("href")).toBe(
    "/tasks/task",
  );
  expect(screen.getByText("Merge request").getAttribute("href")).toContain("/merge_requests/2");
  await user.click(button("Codi-Integration"));
  await user.keyboard("{Escape}");
  await screen.findByText("New report today");
});
it("cancels inline edits without closing the issue or losing comment drafts and retries failed saves", async () => {
  const { user, changeJira } = setup();
  await user.click(await screen.findByRole("button", { name: /Recover drafts/ }));
  const comment = screen.getByRole("textbox", { name: "Add a comment" });
  await user.type(comment, "Keep my comment");
  await user.click(button("Recover drafts"));
  await user.clear(screen.getByRole("textbox", { name: "Summary" }));
  await user.keyboard("  {Enter}");
  expect(button("Save summary").hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(button("Recover drafts"));
  await user.click(button("Add a description…"));
  await user.keyboard("Try this");
  expect(button("Comment").hasAttribute("disabled")).toBe(true);
  await user.click(button("Cancel"));
  expect(changeJira).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button("Add a description…"));
  await user.keyboard("{Enter}Keep this");
  changeJira.mockRejectedValueOnce(new Error("Failed to save"));
  await user.keyboard("{Control>}{Enter}{/Control}");
  await screen.findByText("Failed to save");
  expect(screen.getByDisplayValue("Keep this")).toBeTruthy();
  await user.click(button("Save"));
  await screen.findByRole("button", { name: "Keep this" });
  expect(screen.getByDisplayValue("Keep my comment")).toBe(comment);
  expect(button("Comment").hasAttribute("disabled")).toBe(false);
  await user.click(button("Keep this"));
  await user.click(button("Save"));
  expect(changeJira).toHaveBeenCalledTimes(2);
});
it("keeps the issue type, priority and label editable in Details", async () => {
  const { user, changeJira } = setup();
  await user.click(await screen.findByRole("button", { name: /Design search/ }));
  await choose(user, "Priority", "High");
  await choose(user, "Issue type", "Bug");
  await user.click(button("Experience"));
  await user.clear(screen.getByRole("textbox", { name: "Label" }));
  await user.click(button("Save label"));
  await screen.findByRole("button", { name: "Add label" });
  expect(changeJira.mock.calls.map(([change]) => change)).toEqual([
    { action: "update", id: 1, revision: 1, fields: { priority: "High" } },
    { action: "update", id: 1, revision: 2, fields: { kind: "Bug" } },
    { action: "update", id: 1, revision: 3, fields: { label: "" } },
  ]);
});
it("recovers after load failure and can cancel creation from either view", async () => {
  const user = userEvent.setup();
  renderPage(<JiraPage />, {
    client: {
      jiraBoard: vi
        .fn()
        .mockRejectedValueOnce(new Error("Board unavailable"))
        .mockResolvedValue({ people: [], comments: [], issues: [] }),
    },
  });
  await user.click(await screen.findByText("Try again"));
  await user.click(await screen.findByRole("button", { name: "Create in Ready" }));
  await user.click(button("Cancel"));
  await user.click(button("Backlog"));
  await user.click(button("Create issue"));
  expect(screen.getByRole("combobox", { name: "Status" }).textContent).toBe("New");
  await user.click(button("Cancel"));
});

it("opens a floating status menu with the keyboard and saves the selected field", async () => {
  const { user, changeJira } = setup();
  await user.click(await screen.findByRole("button", { name: "Create" }));
  const status = screen.getByRole("combobox", { name: "Status" });
  status.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("listbox")).toBeTruthy();
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(status.textContent).toBe("In progress"));
  await choose(user, "Issue type", "Bug");
  await choose(user, "Priority", "High");
  await choose(user, "Assignee", "Chris (sample)");
  await user.type(screen.getByLabelText("Summary"), "Recover draft");
  await user.click(button("Create issue"));
  expect(changeJira.mock.calls[0]?.[0]).toMatchObject({
    action: "create",
    fields: { kind: "Bug", priority: "High", assignee: "other", status: "In progress" },
  });
});

it("searches GitLab with no saved repositories and sends the selected path only on submit", async () => {
  const { user, changeJira } = setup(true);
  await user.click(await screen.findByRole("button", { name: /Design search/ }));
  await user.click(button("Codi-Integration"));
  await user.click(button("Choose repository"));
  await user.type(await screen.findByLabelText("Search repositories"), "portal");
  await user.click(await screen.findByRole("option", { name: "group/sub/portal" }));
  expect(changeJira).not.toHaveBeenCalled();
  await screen.findByText(/real Codi Box as Pat in group\/sub\/portal/);
  await user.click(button("Send command"));
  expect(changeJira).toHaveBeenCalledWith(
    expect.objectContaining({
      body: "@Codi-Integration implement this ticket\nRepo: gitlab:group/sub/portal",
    }),
  );
});
