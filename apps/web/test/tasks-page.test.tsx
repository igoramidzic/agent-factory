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
  session.seesAllTasks = true;
  session.user.onboardingCompleted = true;
  query = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
});

function render(path = "/tasks") {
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

it("enables the catalog and GitLab projects before the repository picker opens", () => {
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
  expect(first).toMatch(/<nav[^>]*invisible/);
  // The request is only written once the box is clicked.
  expect(first).not.toMatch(
    /Clear the search field|Choose repository|Start task|My task|Suggestions|Team task/,
  );
  remember(key, "repo");
  expect(render()).toContain("Choose repository");
  remember(key, "send");
  expect(render()).toMatch(/Repository: practice\/storefront.*aria-label="Start task"/);

  remember(key, "tasks");
  const tasks = render();
  // Nothing real is on the page until the tour is over.
  expect(tasks).toMatch(/Improve keyboard navigation.*Clear the search field with Escape/);
  expect(tasks).not.toMatch(
    /<nav[^>]*invisible|My task|Team task|Export ledger entries|Automatic MR tasks/,
  );

  expect(render("/tasks?q=team")).toContain("Team task");
  remember(key, "done");
  expect(render()).toMatch(/Automatic MR tasks.*Merge conflict.*My task.*Team task/);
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
    expect(render().match(/>Start task</g)).toHaveLength(1);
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

it("shows Containers immediately without probing either container endpoint or flashing placeholders", () => {
  const html = render();
  expect(html).toContain('href="/containers"');
  expect(html).toContain("Describe a task");
  expect(html).not.toMatch(
    /Loading tasks|skeleton|Everyone else|>Mine<|Nothing to pick up|Filter tasks|tablist/,
  );
  expect(query.getQueryState(["sandboxes"])).toBeUndefined();
  expect(query.getQueryState(["runners"])).toBeUndefined();
});

it("reveals each list independently, prioritizes active work, and ignores retired status tabs", () => {
  seedTasks("mine", [task("Finished work", "completed"), task("Waiting work", "queued")]);
  const html = render("/tasks?filter=failed");
  expect(html).toMatch(/animate-reveal[^>]*aria-labelledby="mine".*Waiting work.*Finished work/);
  expect(html).not.toMatch(/tablist|Everyone else|skeleton/);

  seedTasks("others", [{ ...task("Team work", "failed"), mine: false }]);
  expect(render()).toMatch(/animate-reveal[^>]*aria-labelledby="others".*Team work/);
  expect(render("/tasks?q=finished")).not.toMatch(/Everyone else|Team work|Waiting work/);
  session.seesAllTasks = false;
  expect(render()).not.toContain("Team work");
});

it("shows a decorative chevron on each active, finished and teammate task", () => {
  seedTasks("mine", [task("Active", "running"), task("Finished", "completed")]);
  seedTasks("others", [{ ...task("Team", "queued"), mine: false }]);
  expect(render().match(/lucide-chevron-right[^>]*aria-hidden="true"/g)).toHaveLength(3);
});

it("keeps personal work visible beyond the history preview", () => {
  seedTasks("mine", [
    ...Array.from({ length: 6 }, (_, n) => task(`Active ${n}`, "running")),
    task("History item", "failed"),
  ]);
  const html = render();
  expect(html).toContain("Active 5");
  expect(html).not.toContain("History item");
  expect(html).toContain("Show more");
});

it("omits an empty team section but keeps an empty suggestions box", () => {
  seedTasks("mine", []);
  seedTasks("others", []);
  query.setQueryData(suggestionKey, { suggestions: [] });
  const html = render();
  expect(html).toContain("No tasks yet");
  expect(html).not.toContain("Everyone else");
  expect(html).toMatch(/Suggestions.*border-dashed.*Nothing to pick up/);
});

it("offers task and dismissal actions above Mine and escapes raw HTML in review text", () => {
  seedTasks("mine", []);
  query.setQueryData(suggestionKey, {
    suggestions: [feedback, { ...feedback, number: 43, noteId: 58, count: 1, followUpId: null }],
  });
  const html = render();
  expect(html).toContain(`href="${feedback.url}"`);
  expect(html).toMatch(/<h2 id="suggestions"[^>]*>Suggestions<\/h2>/);
  expect(html).toMatch(/<h2 id="mine"[^>]*>Mine<\/h2>/);
  expect(html).not.toMatch(/existing merge request|suggestion-action/);
  expect(html).toContain('aria-label="Dismiss suggestion for team/ledger!42"');
  expect(html).toMatch(
    /Suggestions.*Export ledger entries.*2 threads.*href="\/tasks\/original".*@sam.*x &lt; y/,
  );
  expect(html).toMatch(
    /Follow up to address feedback on team\/ledger!42.*1 thread.*Start task to address feedback on team\/ledger!43.*id="mine"/,
  );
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

it("renders GitLab comments on one line without HTML or hidden metadata", () => {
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
  expect(html).toContain('<span class="min-w-0 truncate">Coverage');
  expect(html).not.toMatch(/hidden marker|cut off|&lt;b&gt;|max-h-20 overflow-auto/);
  expect(html).toContain("<strong>test</strong>");
  expect(html).toContain("retry()</code>");
  expect(html).not.toContain("###");
});

it("labels each kind on one merge request with a compact summary and a distinct GitLab link", () => {
  query.setQueryData(suggestionKey, { suggestions: [feedback, conflict, security] });
  const html = render();
  expect(html).toMatch(/Comment<\/span>.*@sam.*x &lt; y/);
  expect(html).not.toContain("Update the existing merge request.");
  expect(html).toMatch(/Merge conflict<\/span>.*Conflicts with main/);
  expect(html).toMatch(/Security<\/span>.*2 high severity findings/);
  for (const [suggestion, label] of [
    [feedback, "View thread"],
    [conflict, "View MR"],
    [security, "View report"],
  ] as const) {
    expect(html).toContain(
      `href="${suggestion.url}" target="_blank" rel="noreferrer" aria-label="${label} on GitLab for team/ledger!42"`,
    );
  }
  expect(html).toContain("Follow up to resolve merge conflicts on team/ledger!42");
  expect(html).toContain("Follow up to address security findings on team/ledger!42");
  expect(html).toContain("Dismiss merge conflict suggestion for team/ledger!42");
  expect(html).toContain("Dismiss security suggestion for team/ledger!42");
  expect(html.match(/2 threads/g)).toHaveLength(1);
});

it("shows the fourth suggestion inline and collapses only two or more extra suggestions", () => {
  const suggestions = Array.from({ length: 5 }, (_, i) => ({
    ...feedback,
    number: i + 1,
    title: `Review ${i + 1}`,
  }));
  query.setQueryData(suggestionKey, { suggestions: suggestions.slice(0, 4) });
  const four = render();
  expect(four).toContain("Review 4");
  expect(four).not.toContain('aria-controls="suggested-tasks"');

  query.setQueryData(suggestionKey, { suggestions });
  const five = render();
  expect(five).toContain("Review 3");
  expect(five).not.toMatch(/Review [45]/);
  expect(five).toContain("Show 2 more");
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
  expect(render()).toContain("Nothing to pick up");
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
  expect(render()).toContain("Nothing to pick up");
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

it("offers a retry for GitLab failures and keeps an empty box without GitLab", async () => {
  const fail = (status: number) =>
    query.prefetchQuery({
      queryKey: suggestionKey,
      queryFn: () => Promise.reject(new ApiError(status, "error", "Request failed")),
    });
  await fail(503);
  expect(render()).toMatch(/GitLab.*Try again/);
  await fail(404);
  const html = render();
  expect(html).not.toContain("Try again");
  expect(html).toMatch(/Suggestions.*border-dashed.*once GitLab is connected/);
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
  expect(error).not.toContain("No containers");
  query.setQueryData(["sandboxes"], { runtime: "podman", sandboxes: [] });
  expect(render("/containers")).toMatch(/animate-reveal.*0 sandboxes in podman.*No containers/);
});

it("offers automatic tasks in a dialog even with no current suggestions", () => {
  query.setQueryData(suggestionKey, { suggestions: [] });
  query.setQueryData(["suggestion-automation", "me"], { enabled: ["security"] });
  const html = render();
  expect(html).toMatch(/Suggestions.*Automatic MR tasks.*1 of 3 on/);
  expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*Automatic MR tasks/);
  expect(html).toContain("Nothing to pick up from your merge requests right now.");
  expect(html).not.toContain("collapsible");
  // The options live in the closed dialog, which has no save button.
  expect(html).not.toContain("Failed security checks");
});

it("keeps the suggestions section on the page when there are none", () => {
  query.setQueryData(suggestionKey, { suggestions: [] });
  const html = render();
  expect(html).toMatch(/Suggestions.*border-dashed.*Nothing to pick up from your merge requests/);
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
  expect(render()).toMatch(/aria-labelledby="mine".*Older.*Fresh/);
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
