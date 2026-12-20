import { ApiError } from "@af/client/browser";
import type { SuggestionDto, TaskDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { useDismissSuggestion, useStartSuggestion } from "../src/hooks/use-suggestions";

import { persistSuggestions, clearSuggestions, readSuggestions } from "../src/lib/suggestion-cache";
import { tourKey, remember, readProgress } from "../src/lib/task-tour";
import { ContainersPage } from "../src/pages/containers";
import { TasksPage } from "../src/pages/tasks";

const session = {
  user: { id: "me", displayName: "Pat", email: "pat@example.com", onboardingCompleted: true },
  seesAllTasks: true,
  gitlabAvailable: true,
  jiraDemo: true,
  client: { startSuggestion: vi.fn(), setSuggestionDismissed: vi.fn() },
};

type ToastOptions = { action: { label: string; onClick(): void } };
const toast = vi.hoisted(() =>
  Object.assign(
    vi.fn<(message: string, options: ToastOptions) => number>(() => 5),
    { dismiss: vi.fn(), error: vi.fn<(message: string, options?: ToastOptions) => void>() },
  ),
);
vi.mock("sonner", () => ({ toast }));

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => session,
}));

let query: QueryClient;
const suggestionKey = ["suggestions", "me"];
beforeEach(() => {
  vi.clearAllMocks();
  session.gitlabAvailable = true;
  session.seesAllTasks = true;
  session.user.onboardingCompleted = true;
  query = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
});

function render(path = "/tasks") {
  if (!query.getQueryData(["catalog"])) query.setQueryData(["catalog"], { tlas: [] });
  // Nothing shows under the composer until the person's tasks have arrived.
  if (!query.getQueryData(["tasks", "all", "mine"])) seedTasks("mine", []);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/tasks" element={<TasksPage />} />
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

const mergeRequest = {
  repoId: "repo",
  project: "team/ledger",
  number: 42,
  title: "Export ledger entries",
  followUpId: "original",
};

const feedback: SuggestionDto = {
  ...mergeRequest,
  url: "https://gitlab.example/team/ledger/-/merge_requests/42#note_57",
  noteId: 57,
  author: "sam",
  excerpt: "Can we escape `x < y` here?",
  count: 2,
};

const conflict: SuggestionDto = {
  ...mergeRequest,
  kind: "conflict",
  revision: "base:head",
  summary: "Conflicts with main",
  url: "https://gitlab.example/team/ledger/-/merge_requests/42",
};

const security: SuggestionDto = {
  ...mergeRequest,
  kind: "security",
  revision: "pipeline:98",
  summary: "2 high severity findings",
  url: "https://gitlab.example/team/ledger/-/pipelines/98/security",
};

function firstVisit() {
  session.user.onboardingCompleted = false;
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  return tourKey("", session.user.email);
}

afterEach(() => vi.unstubAllGlobals());

it("omits GitLab suggestions and stale review links when the connector is disabled", () => {
  session.gitlabAvailable = false;
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  expect(render("/tasks?mr=team/ledger!42")).not.toMatch(
    /Suggested from your merge requests|Connect GitLab|Export ledger entries/,
  );
});

it("prefetches GitLab projects when the catalog still requires a repository", () => {
  query.setQueryData(["catalog"], { tlas: [] });
  expect(render()).toContain("Choose repository");
  for (const queryKey of [["catalog"], ["gitlab", ""]]) {
    const request = query.getQueryCache().find({ queryKey });
    expect(request).toBeDefined();
    expect(request?.options).not.toHaveProperty("enabled", false);
  }
});

it("opens the tour on the composer alone and adds the rest of the page as it goes", () => {
  const key = firstVisit();
  seedTasks("mine", [task("My task", "running")]);
  seedTasks("others", [{ ...task("Team task", "completed"), mine: false }]);
  query.setQueryData(suggestionKey, { suggestions: [feedback, conflict, security] });
  query.setQueryData(["suggestion-automation", "me"], { enabled: ["security"] });

  const first = render();
  expect(first).toContain("Describe a task");
  expect(first).toMatch(/data-slot="sidebar"[^>]*invisible opacity-0/);
  // The request is only written once the box is clicked.
  expect(first).not.toMatch(
    /Clear the search field|Choose repository|Start task|My task|Suggested from|Team task/,
  );
  remember(key, "repo");
  expect(render()).toContain("Choose repository");
  remember(key, "send");
  expect(render()).toMatch(/Repository: practice\/storefront.*aria-label="Start task"/);

  remember(key, "tasks");
  const tasks = render();
  // Nothing real is on the page until the tour is over.
  expect(tasks).toContain("Improve keyboard navigation");
  expect(tasks).toContain("Clear the search field with Escape");
  expect(tasks).not.toMatch(
    /data-slot="sidebar"[^>]*invisible opacity-0|My task|Team task|Export ledger entries|Automatic MR task settings/,
  );
  // The sidebar lists the same pretend work, to look at only.
  expect(tasks).toMatch(/<nav aria-label="Chats" inert="".*Clear the search field.*<main/);

  expect(render("/tasks?q=team")).toContain("Team task");
  remember(key, "done");
  expect(render()).toMatch(/tasks=team.*My task.*Automatic MR task settings.*Merge conflict/);
  expect(render("/tasks?tasks=team")).toContain("Team task");
  expect(render()).not.toMatch(/Clear the search field with Escape|Improve keyboard navigation/);
});

it("keeps real work out of reach while the tour explains it", () => {
  const key = firstVisit();
  remember(key, "gitlab");
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  expect(render()).toContain("inert");
  // Only pretend controls are on the page in the steps done by hand.
  remember(key, "send");
  expect(render()).not.toContain("inert");
});

it("explains one suggestion, even without GitLab, and keeps it through the last step", () => {
  const key = firstVisit();
  query.setQueryData(suggestionKey, { suggestions: [] });
  for (const step of ["tasks", "gitlab", "ready"] as const) {
    remember(key, step);
    expect(render().match(/data-tour="suggestion"/g)).toHaveLength(1);
  }
  expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [] });
});

it("remembers completion across a database reset without crossing accounts or deployments", () => {
  const key = firstVisit();
  remember(key, "done");
  remember(key, "repo");
  expect(readProgress(tourKey("", "PAT@example.com"))).toBe("done");
  expect(readProgress(tourKey("/other", session.user.email))).toBe("request");
  expect(readProgress(tourKey("", "other@example.com"))).toBe("request");
  const original = session.user;
  session.user = { ...original, id: "new-uuid" };
  try {
    expect(render()).not.toContain("invisible opacity-0");
  } finally {
    session.user = original;
  }
});

it("lets the account remember completion when storage is blocked", () => {
  vi.stubGlobal("localStorage", {
    getItem() {
      throw new Error("denied");
    },
  });
  expect(() => remember("key", "done")).not.toThrow();
  expect(render()).not.toContain("invisible opacity-0");
  session.user.onboardingCompleted = false;
  expect(render()).toContain("invisible opacity-0");
});

it("keeps debugging and Jira out of the sidebar without probing box endpoints", () => {
  const html = render();
  expect(html).not.toMatch(/href="\/(containers|jira)"/);
  expect(html).toContain('aria-label="New chat"');
  expect(html).toContain("Describe a task");
  expect(html).not.toMatch(
    /Loading tasks|skeleton|Everyone else|>Mine<|Nothing to pick up|Filter tasks|tablist/,
  );
  expect(query.getQueryState(["sandboxes"])).toBeUndefined();
  expect(query.getQueryState(["runners"])).toBeUndefined();
});

it("shows your tasks or the team's, most pressing first, and ignores retired status tabs", () => {
  seedTasks("mine", [task("Finished work", "completed"), task("Waiting work", "queued")]);
  const html = render("/tasks?filter=failed");
  expect(html).toMatch(
    /animate-reveal.*aria-labelledby="working".*Waiting work.*aria-labelledby="earlier".*Finished work/,
  );
  expect(html).not.toMatch(/tablist|tasks=team|skeleton|>Mine</);

  seedTasks("others", [{ ...task("Team work", "failed"), mine: false }]);
  // Yours stay in front. The team's are one press away, and a search looks through both.
  const mine = render();
  expect(mine).toMatch(
    /aria-label="New chat" aria-current="page".*href="\/tasks\?tasks=team".*Waiting work/,
  );
  expect(mine).not.toContain("Team work");
  const team = render("/tasks?tasks=team");
  expect(team).toMatch(/aria-labelledby="team-finished".*Team work/);
  expect(pageOf(team)).not.toMatch(/Waiting work|Suggested from/);
  // The sidebar keeps listing your chats, whatever the page shows.
  expect(team).toMatch(/<nav aria-label="Chats".*Waiting work.*<main/);
  const found = render("/tasks?q=finished");
  expect(found).not.toMatch(/aria-current="page"|Team work/);
  expect(pageOf(found)).toContain("Finished work");
  expect(pageOf(found)).not.toContain("Waiting work");
  expect(render("/tasks?q=work")).toMatch(/Results for “work”.*Waiting work.*Team work/);
  session.seesAllTasks = false;
  expect(render("/tasks?tasks=team")).not.toMatch(/Team work|tasks=team/);
});

it("keeps the new chat clear of history and activity, including inside a project", () => {
  query.setQueryData(["catalog"], { tlas: [], conversationsAvailable: true, chatWorkspace: true });
  seedTasks("mine", [
    { ...task("Old result", "completed"), finishedAt: "2026-01-01T00:00:00.000Z" },
    task("In progress", "running"),
  ]);
  for (const path of ["/tasks", "/tasks?project=example"]) {
    const html = render(path);
    expect(html).toContain("Old result");
    const page = pageOf(html);
    expect(page).toContain("Start a chat");
    expect(page).not.toMatch(
      /Earlier|Old result|In progress|Suggested from|New results|New in Boxes/,
    );
    expect(page).toContain("What should we work on?");
  }
  expect(pageOf(render("/tasks?tasks=mine"))).toContain("Earlier");
  expect(pageOf(render("/tasks?tasks=mine"))).not.toContain("<figure");
  expect(pageOf(render("/tasks?q=Old"))).toContain("Old result");
});

it("asks for answers first, then shows work under way, new results and the log", () => {
  const later = { finishedAt: "2999-01-01T00:00:00.000Z" };
  seedTasks("mine", [
    { ...task("Old result", "completed"), finishedAt: "2026-01-01T00:00:00.000Z" },
    { ...task("Fresh result", "completed"), ...later },
    { ...task("Broke", "failed"), ...later, error: "Setup failed\nmore" },
    { ...task("Stopped", "cancelled"), ...later },
    task("Active", "running"),
    { ...task("Asked", "awaiting_input"), unansweredQuestions: "**Which one?**\n- A\n- B" },
  ]);
  seedTasks("others", [
    { ...task("Team asked", "awaiting_input"), mine: false },
    { ...task("Team done", "completed"), ...later, mine: false },
  ]);
  const html = render();
  expect(html).toMatch(
    /Needs your answer.*Asked.*Which one\?.*>Answer<.*Working.*Active.*New results.*Mark all as seen.*Suggested from.*Earlier/,
  );
  // What finished since the last look is news. Stopping a task yourself is not.
  expect(html).toMatch(/id="results".*Fresh result.*Broke.*Setup failed.*id="suggestions"/);
  expect(html).toMatch(/id="earlier".*Old result/);
  expect(html).toMatch(/id="earlier".*Stopped/);
  // Rows carry one line of a question or an error. The rest is on the task.
  expect(html).not.toMatch(/- A|Setup failed\s+more|Team asked/);
  expect(html).toMatch(/tasks=team/);

  // The team's are to look at: nothing to answer, and no news of their own.
  const team = render("/tasks?tasks=team");
  expect(team).toMatch(/Waiting for an answer.*Team asked.*Finished.*Team done/);
  expect(pageOf(team)).not.toMatch(/>Answer<|New results|Needs your answer|Asked</);
});

it("says in words what each task under way is doing, with no bar to read it from", () => {
  seedTasks("mine", [
    task("Coding", "running"),
    task("Queued", "queued"),
    { ...task("Chatting", "running"), workflow: "conversation" },
  ]);
  const page = pageOf(render());
  expect(page).toMatch(/Coding.*<span>Starting<\/span>/);
  expect(page).toMatch(/Queued.*<span>Waiting to start<\/span>/);
  expect(page).toMatch(/Chatting.*<span>Answering<\/span>/);
  expect(page).not.toMatch(/aria-label="Pipeline"|\((?:current|pending)\)/);
});

it("lists active and finished work together, with nothing to expand", () => {
  seedTasks("mine", [
    ...Array.from({ length: 6 }, (_, n) => task(`Active ${n}`, "running")),
    task("History item", "failed"),
  ]);
  const html = render();
  expect(html).toMatch(/Active 5.*History item/);
  expect(html).not.toMatch(/Show more|Show less/);
});

it("omits an empty team switch but keeps the suggestions heading", () => {
  seedTasks("mine", []);
  seedTasks("others", []);
  query.setQueryData(suggestionKey, { suggestions: [] });
  const html = render();
  expect(html).toContain("No tasks yet");
  expect(html).not.toContain("tasks=team");
  expect(html).toMatch(/Suggested from your merge requests.*Nothing to fix on your open merge/);
});

it("gives each merge request one row to open and one dismissal, above the log", () => {
  seedTasks("mine", [task("Old work", "completed")]);
  query.setQueryData(suggestionKey, {
    suggestions: [feedback, { ...feedback, number: 43, noteId: 58, count: 1, followUpId: null }],
  });
  const html = render();
  // Reading happens here, so the list itself has no way out to GitLab.
  expect(html).not.toMatch(/gitlab\.example|View thread|existing merge request/);
  expect(html).toMatch(/<h2 id="suggestions"[^>]*>.*Suggested from your merge requests/);
  expect(html).not.toMatch(/>Mine</);
  expect(html).toMatch(
    /Suggested from.*Open Export ledger entries, team\/ledger!42.*2 review threads.*sam:.*x &lt; y/,
  );
  expect(html).toMatch(
    /Dismiss suggestion for team\/ledger!42.*1 review thread.*Dismiss suggestion for team\/ledger!43.*id="earlier".*Old work/,
  );
  // A task is started from the panel, after reading what it would take on.
  expect(html).not.toMatch(/Start a task to|>Address comments</);
});

it("distinguishes GitLab merge requests from GitHub pull requests in task rows", () => {
  const result = {
    kind: "pull_request",
    branch: "docs",
    draft: false,
    reviewerRequested: null,
  } as const;
  seedTasks("mine", [
    {
      ...task("gitlab", "completed"),
      result: { ...result, url: "https://gitlab.example/team/docs/-/merge_requests/9", number: 9 },
    },
    {
      ...task("github", "completed"),
      result: { ...result, url: "https://github.com/team/docs/pull/25", number: 25 },
    },
  ]);
  const html = render();
  expect(html).toContain("</svg>!9");
  expect(html).toContain("</svg>#25");
});

it("previews GitLab comments without HTML or hidden metadata", () => {
  seedTasks("mine", []);
  query.setQueryData(suggestionKey, {
    suggestions: [
      {
        ...feedback,
        excerpt:
          "<!-- hidden marker -->\n### <b>Coverage</b>\nPlease **test** `retry()`.<!-- cut off",
      },
    ],
  });
  const html = render();
  expect(html).toContain('<span class="">Coverage');
  expect(html).not.toMatch(/hidden marker|cut off|&lt;b&gt;|max-h-20 overflow-auto/);
  expect(html).toContain("<strong>test</strong>");
  expect(html).toContain("retry()</code>");
  expect(html).not.toContain("###");
});

it("lists a merge request once, however much it needs, most urgent first", () => {
  query.setQueryData(suggestionKey, { suggestions: [feedback, conflict, security] });
  const html = render();
  expect(html.match(/>Export ledger entries</g)).toHaveLength(1);
  // What blocks the merge comes first, whatever order GitLab was read in.
  expect(html).toMatch(
    /Merge conflict · 2 high severity findings · 2 review threads.*sam:.*x &lt; y/,
  );
  expect(html.match(/aria-label="Dismiss suggestion for team\/ledger!42"/g)).toHaveLength(1);
  expect(html).not.toMatch(/Start a task to|Resolve conflict|pipelines\/98/);
});

it("shows every merge request that needs something, with nothing to expand", () => {
  const suggestions = Array.from({ length: 5 }, (_, i) => ({
    ...feedback,
    number: i + 1,
    title: `Review ${i + 1}`,
  }));
  query.setQueryData(suggestionKey, { suggestions });
  const five = render();
  expect(five).toMatch(/Review 1.*Review 5/);
  expect(five).not.toMatch(/Show \d+ more|Show less|aria-controls="suggested-tasks"/);
});

function renderAction<T>(useAction: () => T) {
  let result!: T;
  function Action() {
    result = useAction();
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <Action />
    </QueryClientProvider>,
  );
  return result;
}

it("sends only the feedback identifiers and retires only the started suggestion", async () => {
  const remaining = { ...feedback, repoId: "another", noteId: 58 };
  query.setQueryData(suggestionKey, { suggestions: [feedback, remaining] });
  query.setQueryData(["catalog"], { tlas: [] });
  session.client.startSuggestion.mockResolvedValueOnce({ id: "original" });
  const start = renderAction(useStartSuggestion);
  await start.mutateAsync(feedback);
  expect(session.client.startSuggestion).toHaveBeenCalledWith({
    repoId: "repo",
    number: 42,
    noteId: 57,
  });
  expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [remaining] });
  expect(query.getQueryState(["catalog"])?.isInvalidated).toBe(true);
});

it.each([
  [
    { ...feedback, kind: "comment" as const },
    { kind: "comment", noteId: 57 },
  ],
  [conflict, { kind: "conflict", revision: conflict.revision }],
  [security, { kind: "security", revision: security.revision }],
] as const)(
  "dismiss and undo %o independently, then hide the whole merge request when starting",
  async (suggestion, ref) => {
    const other = { ...feedback, number: 43, noteId: 58 };
    const all = [feedback, conflict, security, other];
    query.setQueryData(suggestionKey, { suggestions: all });
    const index = all.findIndex((s) => (s.kind ?? "comment") === suggestion.kind);
    renderAction(useDismissSuggestion)(suggestion, index);
    await vi.waitFor(() => expect(query.isMutating()).toBe(0));
    expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: all.toSpliced(index, 1) });
    toast.mock.calls[0]![1].action.onClick();
    await vi.waitFor(() => expect(query.isMutating()).toBe(0));
    expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: all.with(index, suggestion) });
    const ids = { project: "team/ledger", number: 42, ...ref };
    expect(session.client.setSuggestionDismissed.mock.calls).toEqual([
      [{ ...ids, dismissed: true }],
      [{ ...ids, dismissed: false }],
    ]);
    session.client.startSuggestion.mockResolvedValueOnce({ id: "original" });
    await renderAction(useStartSuggestion).mutateAsync(suggestion);
    expect(session.client.startSuggestion).toHaveBeenCalledWith({
      repoId: "repo",
      number: 42,
      ...ref,
    });
    expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [other] });
  },
);

it("hides the last suggestion immediately and applies a fast Undo in click order", async () => {
  const save = session.client.setSuggestionDismissed;
  let finish!: () => void;
  save.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  renderAction(useDismissSuggestion)(feedback, 0);
  expect(render()).toContain("Nothing to fix on your open merge requests");
  const [message, { action }] = toast.mock.calls[0]!;
  expect(message).toBe("Suggestion dismissed");
  expect(action.label).toBe("Undo");
  action.onClick();
  expect(render()).toContain(feedback.title);
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  finish();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  const ids = { project: "team/ledger", number: 42, noteId: 57 };
  expect(save.mock.calls).toEqual([[{ ...ids, dismissed: true }], [{ ...ids, dismissed: false }]]);
  expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [feedback] });
});

it("keeps a newer review visible through dismissal and undo", async () => {
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  renderAction(useDismissSuggestion)(feedback, 0);
  const newer = { ...feedback, noteId: 59, title: "New review" };
  query.setQueryData(suggestionKey, { suggestions: [newer] });
  expect(render()).toContain("New review");
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  toast.mock.calls[0]![1].action.onClick();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [newer] });
});

it("keeps a new failing pipeline visible while dismissing the previous report", async () => {
  query.setQueryData(suggestionKey, { suggestions: [security] });
  renderAction(useDismissSuggestion)(security, 0);
  const newer = { ...security, revision: "pipeline:99", summary: "New pipeline" };
  query.setQueryData(suggestionKey, { suggestions: [newer, conflict] });
  expect(render()).toContain("New pipeline");
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  toast.mock.calls[0]![1].action.onClick();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(query.getQueryData(suggestionKey)).toEqual({ suggestions: [newer, conflict] });
});

it("rolls back a refused dismissal, dismisses its toast and rechecks the list", async () => {
  session.client.setSuggestionDismissed.mockRejectedValueOnce(new Error("Save failed"));
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  renderAction(useDismissSuggestion)(feedback, 0);
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(render()).toContain(feedback.title);
  expect(toast.dismiss).toHaveBeenCalledWith(5);
  expect(toast.error).toHaveBeenCalledWith("Could not dismiss suggestion.");
  expect(query.getQueryState(suggestionKey)?.isInvalidated).toBe(true);
});

it("offers another chance to undo if saving the restore fails", async () => {
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  renderAction(useDismissSuggestion)(feedback, 0);
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  session.client.setSuggestionDismissed.mockRejectedValueOnce(new Error("Offline"));
  toast.mock.calls[0]![1].action.onClick();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(render()).toContain("Nothing to fix on your open merge requests");
  const [message, options] = toast.error.mock.calls[0]!;
  expect(message).toBe("Could not undo dismissal.");
  expect(options?.action.label).toBe("Try again");
  options!.action.onClick();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(render()).toContain(feedback.title);
});

it("ignores a stale Undo after sign-out without recreating the prior user's cache", async () => {
  const save = session.client.setSuggestionDismissed;
  query.setQueryData(suggestionKey, { suggestions: [feedback] });
  renderAction(useDismissSuggestion)(feedback, 0);
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  query.clear();
  query.setQueryData(["suggestions", "next-user"], { suggestions: [] });
  toast.mock.calls[0]![1].action.onClick();
  await vi.waitFor(() => expect(query.isMutating()).toBe(0));
  expect(save).toHaveBeenCalledTimes(1);
  expect(query.getQueryData(suggestionKey)).toBeUndefined();
  expect(query.getQueryData(["suggestions", "next-user"])).toEqual({ suggestions: [] });
});

it("offers a retry for GitLab failures and says what is missing without GitLab", async () => {
  const fail = (status: number) =>
    query.prefetchQuery({
      queryKey: suggestionKey,
      queryFn: () => Promise.reject(new ApiError(status, "error", "Request failed")),
    });
  await fail(503);
  expect(render()).toMatch(/Couldn’t reach GitLab.*>Retry</);
  await fail(404);
  const html = render();
  expect(html).not.toContain(">Retry<");
  expect(html).toMatch(/Suggested from your merge requests.*Connect GitLab/);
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

it("offers automatic tasks in a dialog even with no current suggestions", () => {
  query.setQueryData(suggestionKey, { suggestions: [] });
  query.setQueryData(["suggestion-automation", "me"], { enabled: ["security"] });
  const html = render();
  expect(html).toMatch(/Suggested from your merge requests.*Automatic.*1 of 3 on/);
  expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*Automatic/);
  expect(html).toContain('aria-label="Automatic MR task settings"');
  expect(html).toContain("Nothing to fix on your open merge requests.");
  expect(html).not.toContain("collapsible");
  // The options live in the closed dialog, which has no save button.
  expect(html).not.toContain("Failed security checks");
});

it("keeps the suggestions section on the page when there are none", () => {
  query.setQueryData(suggestionKey, { suggestions: [] });
  const html = render();
  expect(html).toMatch(/Suggested from your merge requests.*Nothing to fix on your open merge/);
});

it("distinguishes task creation from the latest follow-up without guessing older sources", () => {
  seedTasks("mine", [
    {
      ...task("automatic", "queued"),
      startSource: "automatic",
      startTrigger: "security",
      followUpSource: "manual",
    },
    {
      ...task("manual", "completed"),
      startSource: "manual",
      followUpSource: "automatic",
      followUpTrigger: "conflict",
    },
    { ...task("agent", "completed"), startSource: "mcp", followUpSource: "manual" },
    task("legacy", "completed"),
  ]);
  const html = render();
  expect(html.match(/>Automatic( follow-up)?<\/span>/g)).toHaveLength(2);
  expect(html.match(/>MCP<\/span>/g)).toHaveLength(1);
  expect(html).not.toContain("Manual");
  expect(html).toContain("Automatic follow-up");
  expect(html).toContain("A failed security check on the merge request");
  expect(html).toContain("Merge conflicts on the merge request");
});

it("shares one personal list across the shell, composer and history and includes older active work", () => {
  query.setQueryData(["tasks", "all", "mine"], {
    pages: [
      { tasks: [task("Fresh", "completed")], olderActive: [task("Older", "awaiting_input")] },
    ],
    pageParams: [""],
  });
  expect(render()).toMatch(/aria-labelledby="answer".*Older.*aria-labelledby="earlier".*Fresh/);
  expect(
    query
      .getQueryCache()
      .findAll({ queryKey: ["tasks"] })
      .map((q) => q.queryKey),
  ).toEqual([
    ["tasks", "all", "mine"],
    ["tasks", "all", "others"],
  ]);
});

it("restores only this user's suggestions as stale and persists committed changes", () => {
  let saved: string | null = null;
  vi.stubGlobal("sessionStorage", {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
    removeItem: () => {
      saved = null;
    },
  });
  try {
    persistSuggestions(query);
    query.setQueryData(suggestionKey, { suggestions: [feedback] });
    expect(readSuggestions("other")).toBeUndefined();
    query = new QueryClient();
    expect(render()).toContain("Export ledger entries");
    expect(query.getQueryState(suggestionKey)?.dataUpdatedAt).toBe(0);
    persistSuggestions(query);
    query.setQueryData(suggestionKey, { suggestions: [] });
    expect(readSuggestions("me")).toEqual({ suggestions: [] });
    clearSuggestions();
    expect(readSuggestions("me")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
