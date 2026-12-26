import type { TaskDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { TooltipProvider } from "../src/components/ui/tooltip";

import { TasksPage } from "../src/pages/tasks";

const session = {
  user: { id: "me", displayName: "Pat", email: "pat@example.com" },
  seesAllTasks: true,
  gitlabAvailable: true,
  jiraDemo: true,
  client: {},
};

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => session,
}));

let query: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  session.gitlabAvailable = true;
  query = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
});

function render(path = "/") {
  if (!query.getQueryData(["catalog"])) query.setQueryData(["catalog"], { tlas: [] });
  if (!query.getQueryData(["tasks", "all"])) seedTasks([]);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<TasksPage />} />
            </Route>
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The page itself, without the sidebar, which lists every one of the person's chats. */
function pageOf(html: string) {
  return html.slice(html.indexOf("<main"));
}

function task(id: string, status: TaskDto["status"]): TaskDto {
  return {
    id,
    status,
    title: id,
    prompt: id,
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    mine: true,
    requester: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    startedAt: null,
    finishedAt: null,
  };
}

function seedTasks(tasks: TaskDto[]) {
  query.setQueryData(["tasks", "all"], { pages: [{ tasks }], pageParams: [""] });
}

it("opens on the composer and keeps Jira out of the sidebar", () => {
  const html = render();
  expect(html).not.toContain('href="/jira"');
  expect(html).toContain('aria-label="New chat"');
  expect(html).toContain("Message");
  expect(html).not.toMatch(/Loading tasks|skeleton|Nothing to pick up|Filter tasks|tablist/);
});

it("keeps the new chat clear of history and activity, including inside a project", () => {
  query.setQueryData(["catalog"], {
    tlas: [],
    conversationsAvailable: true,
    chatWorkspace: true,
    workspaceEnvironments: true,
    projects: true,
  });
  seedTasks([
    { ...task("Old result", "completed"), finishedAt: "2026-01-01T00:00:00.000Z" },
    task("In progress", "running"),
  ]);
  for (const path of ["/", "/?project=example", "/?tasks=mine", "/?mr=ledger!42", "/?q=Old"]) {
    const html = render(path);
    expect(html).toContain("Old result");
    const page = pageOf(html);
    expect(page).toContain("Start a chat");
    expect(page).toContain('aria-label="No project"');
    expect(page).not.toContain("Choose repository");
    expect(page).not.toMatch(
      /Earlier|Old result|In progress|Suggested from|New results|New in Boxes/,
    );
    expect(page).toContain("What should we work on?");
  }
});
