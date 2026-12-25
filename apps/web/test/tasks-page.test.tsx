import { ApiError } from "@af/client/browser";
import type { TaskDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { TooltipProvider } from "../src/components/ui/tooltip";

import { ContainersPage } from "../src/pages/containers";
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
  if (!query.getQueryData(["tasks", "all", "mine"])) seedTasks("mine", []);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<TasksPage />} />
              <Route path="/containers" element={<ContainersPage />} />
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
    mine: true,
    title: id,
    prompt: id,
    requester: null,
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    startedAt: null,
    finishedAt: null,
  };
}

function seedTasks(scope: "mine" | "others", tasks: TaskDto[]) {
  query.setQueryData(["tasks", "all", scope], { pages: [{ tasks }], pageParams: [""] });
}

it("keeps debugging and Jira out of the sidebar without probing box endpoints", () => {
  const html = render();
  expect(html).not.toMatch(/href="\/(containers|jira)"/);
  expect(html).toContain('aria-label="New chat"');
  expect(html).toContain("Message");
  expect(html).not.toMatch(
    /Loading tasks|skeleton|Everyone else|>Mine<|Nothing to pick up|Filter tasks|tablist/,
  );
  expect(query.getQueryState(["sandboxes"])).toBeUndefined();
  expect(query.getQueryState(["runners"])).toBeUndefined();
});

it("keeps the new chat clear of history and activity, including inside a project", () => {
  query.setQueryData(["catalog"], {
    tlas: [],
    conversationsAvailable: true,
    chatWorkspace: true,
    workspaceEnvironments: true,
    projects: true,
  });
  seedTasks("mine", [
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

it("reveals local containers after a runner 404 and reports real failures without an empty state", async () => {
  const fail = (key: string, status: number) =>
    query.prefetchQuery({
      queryKey: [key],
      queryFn: () => Promise.reject(new ApiError(status, "error", "Service unavailable")),
    });
  expect(render("/containers")).not.toContain('data-slot="card"');
  await fail("runners", 503);
  expect(render("/containers")).toContain("Service unavailable");
  await fail("runners", 404);
  await fail("sandboxes", 503);
  const error = render("/containers");
  expect(error).toContain("Service unavailable");
  expect(error).not.toContain("No boxes");
  query.setQueryData(["sandboxes"], { runtime: "podman", sandboxes: [] });
  expect(render("/containers")).toMatch(/animate-reveal.*0 boxes in podman.*No boxes/);
});
