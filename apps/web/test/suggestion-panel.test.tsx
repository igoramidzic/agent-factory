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

function open(suggestions: SuggestionDto[], suggestionThreads = vi.fn()) {
  let listed = suggestions;
  const setSuggestionDismissed = vi.fn(
    async ({ number, kind }: { number: number; kind?: string }) => {
      listed = listed.filter((s) => s.number !== number || (s.kind ?? "comment") !== kind);
    },
  );
  renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<TasksPage />} />
      </Route>
    </Routes>,
    {
      path: "*",
      route: "/tasks",
      session: { suggestionsAvailable: true },
      client: {
        suggestionThreads,
        setSuggestionDismissed,
        listSuggestions: async () => ({ suggestions: listed }),
        suggestionAutomation: async () => ({ enabled: [] }),
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({ tlas: [] }),
        gitlabStatus: async () => {
          throw new ApiError(404, "unavailable", "Unavailable");
        },
      },
    },
  );
  return { user: userEvent.setup(), suggestionThreads, setSuggestionDismissed };
}

it("groups what one merge request needs and links to the merge request itself", () => {
  expect(groupSuggestions([security, feedback, conflict])).toMatchObject([
    { key: "docs!7", url: security.url, issues: [{ index: 0 }] },
    {
      key: "repo!42",
      title: "Export ledger entries",
      url: conflict.url,
      issues: [
        { suggestion: feedback, index: 1 },
        { suggestion: conflict, index: 2 },
      ],
    },
  ]);
});

it("shows a comment as its author wrote it, without hidden markers or layout tags", () => {
  expect(
    commentText("<!-- bot:1 --><details><summary>Why</summary>\n\nUse `Map<string, T>`.</details>"),
  ).toBe("Why\n\nUse `Map<string, T>`.");
});

it("reads review comments in full beside the list, then steps through and closes", async () => {
  const { user, suggestionThreads, setSuggestionDismissed } = open(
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
  const row = await screen.findByRole("button", { name: "Read the comments on team/ledger!42" });
  expect(screen.queryByRole("complementary")).toBeNull();
  await user.click(row);

  const panel = await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  expect(suggestionThreads).toHaveBeenCalledWith({ repoId: "repo", number: 42, noteId: 57 });
  expect(await within(panel).findByText("everywhere")).toBeTruthy();
  expect(panel.textContent).toContain("src/export.ts:12");
  expect(panel.textContent).toContain("Should this be quoted?");
  expect(panel.textContent).toContain("@sam3h ago");
  expect(panel.textContent).not.toContain("review:1");
  // Everything the merge request needs is here, each with its own task.
  within(panel).getByRole("button", {
    name: "Start task to resolve merge conflicts on team/ledger!42",
  });
  within(panel).getByRole("button", { name: "Start task to address feedback on team/ledger!42" });
  expect(panel.textContent).toContain("1 of 2");

  await user.click(within(panel).getByRole("button", { name: "Next merge request" }));
  const next = await screen.findByRole("complementary", { name: "Merge request team/docs!7" });
  expect(within(next).getByRole("link", { name: /Open the failed check/ })).toHaveProperty(
    "href",
    security.url,
  );
  expect(suggestionThreads).toHaveBeenCalledTimes(1);

  // Putting the last of it away moves on to what is left.
  await user.click(
    within(next).getByRole("button", { name: "Dismiss security suggestion for team/docs!7" }),
  );
  expect(setSuggestionDismissed).toHaveBeenCalledWith(
    expect.objectContaining({ project: "team/docs", number: 7, kind: "security", dismissed: true }),
  );
  await screen.findByRole("complementary", { name: "Merge request team/ledger!42" });
  expect(screen.queryByRole("button", { name: "Next merge request" })).toBeNull();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

it("keeps the preview and offers another try when GitLab cannot be read", async () => {
  const suggestionThreads = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(502, "gitlab_unavailable", "Could not check GitLab."))
    .mockResolvedValue({ threads: [] });
  const { user } = open([feedback], suggestionThreads);
  await user.click(
    await screen.findByRole("button", { name: "Read the comments on team/ledger!42" }),
  );
  const panel = await screen.findByRole("complementary");
  expect(await within(panel).findByText("Could not check GitLab.")).toBeTruthy();
  expect(panel.textContent).toContain("Can we escape the separator…");
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  expect(await within(panel).findByText(/answered or resolved/)).toBeTruthy();
  await user.click(within(panel).getByRole("button", { name: "Close merge request" }));
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});
