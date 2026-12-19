// @vitest-environment jsdom
import { ApiError } from "@af/client/browser";
import type { SuggestionDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { commentText } from "../src/components/markdown";
import { groupSuggestions } from "../src/hooks/use-suggestions";
import { TasksPage } from "../src/pages/tasks";
import { renderPage } from "./render";

const ledger = {
  repoId: "repo",
  project: "team/ledger",
  number: 42,
  title: "Export ledger entries",
  followUpId: null,
};
const feedback: SuggestionDto = {
  ...ledger,
  url: "https://gitlab.example/team/ledger/-/merge_requests/42#note_57",
  noteId: 57,
  author: "sam",
  excerpt: "Can we escape the separator…",
  count: 2,
};
const conflict: SuggestionDto = {
  ...ledger,
  kind: "conflict",
  revision: "head",
  summary: "Conflicts with main",
  url: "https://gitlab.example/team/ledger/-/merge_requests/42",
};
const security: SuggestionDto = {
  repoId: "docs",
  project: "team/docs",
  number: 7,
  title: "Upgrade the image parser",
  followUpId: null,
  kind: "security",
  revision: "98:head",
  summary: "2 high severity findings",
  url: "https://gitlab.example/team/docs/-/pipelines/98/security",
};

function open(suggestions: SuggestionDto[], suggestionThreads = vi.fn(), route = "/tasks") {
  let listed = suggestions;
  const setSuggestionDismissed = vi.fn(
    async ({ number, kind }: { number: number; kind?: string }) => {
      listed = listed.filter((s) => s.number !== number || (s.kind ?? "comment") !== kind);
    },
  );
  const startSuggestion = vi.fn().mockRejectedValue(new ApiError(409, "conflict", "Not now."));
  renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<TasksPage />} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
      session: { suggestionsAvailable: true },
      client: {
        suggestionThreads,
        setSuggestionDismissed,
        startSuggestion,
        listSuggestions: async () => ({ suggestions: listed }),
        suggestionAutomation: async () => ({ enabled: [] }),
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({
          tlas: [],
          taskModels: { default: "fast", available: ["fast", "deep"] },
        }),
        gitlabStatus: async () => {
          throw new ApiError(404, "unavailable", "Unavailable");
        },
      },
    },
  );
  return { user: userEvent.setup(), suggestionThreads, setSuggestionDismissed, startSuggestion };
}

it("groups what one merge request needs, most urgent first, and links to the merge request", () => {
  expect(groupSuggestions([security, feedback, conflict])).toMatchObject([
    { key: "docs!7", url: security.url, needs: [{ index: 0 }] },
    {
      key: "repo!42",
      title: "Export ledger entries",
      url: conflict.url,
      // What blocks the merge comes before what a reviewer said.
      needs: [
        { suggestion: conflict, index: 2 },
        { suggestion: feedback, index: 1 },
      ],
    },
  ]);
});

it("shows a comment as its author wrote it, without hidden markers or layout tags", () => {
  expect(
    commentText("<!-- bot:1 --><details><summary>Why</summary>\n\nUse `Map<string, T>`.</details>"),
  ).toBe("Why\n\nUse `Map<string, T>`.");
});

const openLedger = { name: "Open Export ledger entries, team/ledger!42" };

it("reads review comments in full beside the list, then steps through and closes", async () => {
  const { user, suggestionThreads, setSuggestionDismissed, startSuggestion } = open(
    [feedback, conflict, security],
    vi.fn().mockResolvedValue({
      threads: [
        {
          id: "a",
          path: "src/export.ts",
          line: 12,
          notes: [
            { id: 50, author: "pat", body: "Should this be quoted?" },
            {
              id: 57,
              author: "sam",
              body: "<!-- review:1 -->Can we escape the separator **everywhere** it is written?",
              createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
            },
          ],
        },
      ],
    }),
  );
  const row = await screen.findByRole("button", openLedger);
  expect(screen.queryByRole("complementary")).toBeNull();
  await user.click(row);

  const panel = await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  expect(suggestionThreads).toHaveBeenCalledWith({ repoId: "repo", number: 42, noteId: 57 });
  expect(await within(panel).findByText("everywhere")).toBeTruthy();
  expect(panel.textContent).toContain("src/export.ts:12");
  expect(panel.textContent).toContain("Should this be quoted?");
  // Each discussion says where it is and who said what, the replies under the comment.
  expect(panel.textContent).toMatch(/src\/export\.ts:121 reply.*patcommented.*samreplied 3h ago/);
  expect(panel.textContent).toContain("Unresolved threads2");
  expect(panel.textContent).not.toContain("review:1");
  expect(panel.textContent).toContain("Merge request 1 of 2");
  expect(panel.textContent).toContain("Merge conflictConflicts with main");
  expect(panel.textContent).toContain("One task does all 2 on this branch, most urgent first.");
  expect(within(panel).getByRole("link", { name: "Open team/ledger!42 on GitLab" })).toHaveProperty(
    "href",
    conflict.url,
  );
  // One task for the merge request, for everything it needs unless something is unticked.
  expect(within(panel).getAllByRole("button", { name: /Start a task/ })).toHaveLength(1);
  const comments = within(panel).getByRole("checkbox", { name: /Comment/ });
  expect(comments).toHaveProperty("checked", true);
  await user.click(
    within(panel).getByRole("button", {
      name: "Start a task to resolve merge conflicts and address feedback on team/ledger!42",
    }),
  );
  expect(startSuggestion).toHaveBeenLastCalledWith({
    repoId: "repo",
    number: 42,
    kind: "conflict",
    revision: "head",
    also: [{ noteId: 57 }],
    model: "fast",
  });

  await user.click(comments);
  expect(panel.textContent).toContain("What you left out stays here as a suggestion.");
  await user.click(
    within(panel).getByRole("button", {
      name: "Start a task to resolve merge conflicts on team/ledger!42",
    }),
  );
  expect(startSuggestion).toHaveBeenLastCalledWith({
    repoId: "repo",
    number: 42,
    kind: "conflict",
    revision: "head",
    model: "fast",
  });
  // With nothing ticked there is nothing to start.
  await user.click(within(panel).getByRole("checkbox", { name: /Merge conflict/ }));
  expect(within(panel).getByRole("button", { name: /Start a task/ })).toHaveProperty(
    "disabled",
    true,
  );
  expect(await within(panel).findByText("Not now.")).toBeTruthy();

  await user.click(within(panel).getByRole("button", { name: "Next merge request" }));
  const next = await screen.findByRole("complementary", { name: "Merge request team/docs!7" });
  expect(within(next).getByRole("link", { name: /Open the failed check/ })).toHaveProperty(
    "href",
    security.url,
  );
  expect(next.textContent).not.toContain("Comments");
  // One need is nothing to choose between. A new task runs on the model picked here.
  expect(within(next).queryByRole("checkbox")).toBeNull();
  await user.click(within(next).getByRole("combobox", { name: "Task model" }));
  await user.click(await screen.findByRole("option", { name: /deep/i }));
  await user.click(
    within(next).getByRole("button", {
      name: "Start a task to address security findings on team/docs!7",
    }),
  );
  expect(startSuggestion).toHaveBeenLastCalledWith({
    repoId: "docs",
    number: 7,
    kind: "security",
    revision: "98:head",
    model: "deep",
  });
  expect(suggestionThreads).toHaveBeenCalledTimes(1);

  // Putting it away moves on to what is left.
  await user.click(
    within(next).getByRole("button", { name: "Dismiss suggestion for team/docs!7" }),
  );
  expect(setSuggestionDismissed).toHaveBeenCalledWith(
    expect.objectContaining({ project: "team/docs", number: 7, kind: "security", dismissed: true }),
  );
  await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  expect(screen.queryByRole("button", { name: "Next merge request" })).toBeNull();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

it("opens the merge request named in the address, once the list has arrived", async () => {
  const threads = vi.fn().mockResolvedValue({ threads: [] });
  open(
    [feedback, security],
    threads,
    `/tasks?mr=${encodeURIComponent(`${security.repoId}!${security.number}`)}`,
  );
  const panel = await screen.findByRole("complementary");
  await within(panel).findByText("Merge request 2 of 2");
  within(panel).getByRole("heading", { name: "Upgrade the image parser" });
});

it("keeps the next suggestion usable while dismissal is saving and closes after the last", async () => {
  const { user, setSuggestionDismissed } = open([conflict, security]);
  let finishSave!: () => void;
  const save = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  setSuggestionDismissed.mockImplementationOnce(() => save);
  await user.click(await screen.findByRole("button", openLedger));
  const first = await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  try {
    await user.click(
      within(first).getByRole("button", { name: "Dismiss suggestion for team/ledger!42" }),
    );
    const next = await screen.findByRole("complementary", { name: "Merge request team/docs!7" });
    await user.click(
      within(next).getByRole("button", { name: "Dismiss suggestion for team/docs!7" }),
    );
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  } finally {
    finishSave();
  }
  await waitFor(() => expect(setSuggestionDismissed).toHaveBeenCalledTimes(2));
  screen.getByRole("heading", { name: "What should we work on?" });
});

it("puts a whole merge request away from its row", async () => {
  const { user, setSuggestionDismissed } = open([feedback, conflict, security]);
  await user.click(
    await screen.findByRole("button", { name: "Dismiss suggestion for team/ledger!42" }),
  );
  await waitFor(() => expect(screen.queryByRole("button", openLedger)).toBeNull());
  expect(setSuggestionDismissed.mock.calls.map(([change]) => change)).toEqual([
    expect.objectContaining({ number: 42, kind: "conflict", dismissed: true }),
    expect.objectContaining({ number: 42, noteId: 57, dismissed: true }),
  ]);
  screen.getByRole("button", { name: "Open Upgrade the image parser, team/docs!7" });
});

it("keeps the preview and offers another try when GitLab cannot be read", async () => {
  const suggestionThreads = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(502, "gitlab_unavailable", "Could not check GitLab."))
    .mockResolvedValue({ threads: [] });
  const { user } = open([feedback], suggestionThreads);
  await user.click(await screen.findByRole("button", openLedger));
  const panel = await screen.findByRole("complementary");
  expect(await within(panel).findByText("Could not check GitLab.")).toBeTruthy();
  expect(panel.textContent).toContain("Can we escape the separator…");
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  expect(await within(panel).findByText(/answered or resolved/)).toBeTruthy();
  await user.click(within(panel).getByRole("button", { name: "Close merge request" }));
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

it("leaves the model to the original task when the merge request continues one", async () => {
  const { user } = open([{ ...conflict, followUpId: "task-1" }]);
  await user.click(await screen.findByRole("button", openLedger));
  const panel = await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  expect(panel.textContent).toContain("Continues the original task");
  expect(within(panel).queryByLabelText("Task model")).toBeNull();
});
