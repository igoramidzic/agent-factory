import { createClient } from "@af/client";
import { factoryConfigSchema, initialState, markNote, type ReviewThread } from "@af/core";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { createGitLabDirectory, ScmError, type AuthoredMergeRequest } from "@af/scm-gitlab";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { createGitLabConnect } from "../src/gitlab";
import { createSuggestions } from "../src/suggestions";

const url = "https://gitlab.example.test/code";
const project = "team/sub/ledger";
const mr = (number: number, author = "ada", path = project): AuthoredMergeRequest => ({
  url: `${url}/${path}/-/merge_requests/${number}`,
  number,
  project: path,
  title: "Retry card charges",
  state: "open",
  draft: false,
  sameRepo: true,
  headBranch: "feature",
  baseBranch: "main",
  headSha: "abc",
  authorLogin: author,
  updatedAt: "2026-08-02T00:00:00Z",
});
function thread(id: number, author = "pat", body = "Please cover retries."): ReviewThread {
  return {
    id: String(id),
    position: null,
    resolvable: false,
    resolved: false,
    notes: [{ id, author, body, system: false }],
  };
}

describe.skipIf(!hasTestDatabase)("GitLab suggestions", () => {
  async function setup(shared = false) {
    const db = await createTestDatabase();
    const { store } = db;
    await syncCatalog(
      db.pool,
      factoryConfigSchema.parse({
        users: [
          { email: "ada@example.test", name: "Ada", scm: { gitlab: "ada" } },
          { email: "eve@example.test", name: "Eve" },
        ],
        tlas: [
          {
            key: "PAY",
            name: "Payments",
            submission: "any-user",
            repos: [
              { name: "ledger", slug: `${url}/${project}.git` },
              { name: "locked", slug: "team/locked", readOnly: true },
            ],
          },
        ],
      }),
      { scmProvider: "gitlab" },
    );
    const directory = createGitLabDirectory({
      url,
      token: "test",
      fetch: () => {
        throw new Error("Unexpected GitLab request");
      },
    });
    const listAuthored = vi.spyOn(directory.reviews, "listAuthored").mockResolvedValue([mr(1)]);
    const listThreads = vi.spyOn(directory.reviews, "listThreads").mockResolvedValue([thread(1)]);
    const inspect = vi
      .spyOn(directory.reviews, "inspect")
      .mockResolvedValue({ hasConflicts: false });
    const getProject = vi.spyOn(directory, "getProject").mockResolvedValue(null);
    const connect = createGitLabConnect({ store, url, directory, catalogPath: null });
    const options = { store, directoryFor: async () => directory, shared, connect };
    const suggestions = createSuggestions(options);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      suggestions,
      tasksVisibleToEveryone: true,
      maxActiveTasks: 1,
    });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    async function signIn(name: string) {
      const user = (await store.findUserByEmail(name + "@example.test"))!;
      const token = generateToken();
      await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
      return createClient({ baseUrl, token });
    }
    const ada = await signIn("ada");
    const eve = await signIn("eve");
    const cleanup = async () => {
      await app.close();
      await db.cleanup();
    };
    return {
      store,
      options,
      suggestions,
      pool: db.pool,
      ada,
      eve,
      baseUrl,
      listAuthored,
      listThreads,
      inspect,
      getProject,
      cleanup,
    };
  }

  it("diagnoses only the caller’s eligible MRs and never fetches a supplied URL", async ({
    onTestFinished,
  }) => {
    const { ada, eve, baseUrl, listAuthored, listThreads, inspect, cleanup } = await setup(true);
    onTestFinished(cleanup);
    const target = mr(1).url + "#note_1";
    await expect(createClient({ baseUrl }).diagnoseSuggestion(target)).rejects.toMatchObject({
      status: 401,
    });
    expect(
      await ada.diagnoseSuggestion("https://wrong.example/team/sub/ledger/-/merge_requests/1"),
    ).toMatchObject({ reason: "wrong_instance" });
    expect(await ada.diagnoseSuggestion("../path!1")).toMatchObject({ reason: "invalid_target" });
    expect(listAuthored).not.toHaveBeenCalled();
    expect(await eve.diagnoseSuggestion(target)).toEqual({
      mode: "shared",
      loginMapped: false,
      reason: "missing_login",
    });
    expect(await ada.diagnoseSuggestion("another/project!1")).toMatchObject({
      reason: "outside_catalog",
    });
    listAuthored.mockResolvedValue([mr(1, "factory")]);
    expect(await ada.diagnoseSuggestion(target)).toEqual({
      mode: "shared",
      loginMapped: true,
      reason: "not_listed",
    });
    expect(inspect).not.toHaveBeenCalled();
    expect(listThreads).not.toHaveBeenCalled();
    listAuthored.mockResolvedValue([mr(1), mr(2)]);
    listThreads.mockResolvedValue([thread(1, "private-reviewer", "confidential comment")]);
    expect(await ada.diagnoseSuggestion(target)).toEqual({
      mode: "shared",
      loginMapped: true,
      reason: "eligible",
      cached: false,
      discussions: 1,
      pending: 1,
    });
    expect(listThreads).toHaveBeenCalledExactlyOnceWith(project, 1);
    expect((await ada.listTasks()).tasks).toEqual([]);
    expect(await ada.suggestionAutomation()).toEqual({ enabled: [] });
  });

  it("bypasses cached results and explains specific notes and suppressed comments", async ({
    onTestFinished,
  }) => {
    const { ada, listThreads, listAuthored, cleanup } = await setup();
    onTestFinished(cleanup);
    const target = project + "!1";
    listThreads.mockResolvedValueOnce([]);
    expect((await ada.listSuggestions()).suggestions).toEqual([]);
    listThreads.mockResolvedValue([thread(1), thread(2, "ada"), { ...thread(3), resolved: true }]);
    expect(await ada.diagnoseSuggestion(target)).toMatchObject({
      reason: "eligible",
      cached: true,
      discussions: 3,
      pending: 1,
    });
    expect((await ada.listSuggestions()).suggestions).toMatchObject([
      { kind: "comment", noteId: 1 },
    ]);
    expect(await ada.diagnoseSuggestion(mr(1).url + "/diffs?view=parallel#note_2")).toMatchObject({
      reason: "author",
    });
    expect(await ada.diagnoseSuggestion(target + "#note_3")).toMatchObject({ reason: "resolved" });
    expect(await ada.diagnoseSuggestion(target + "#note_4")).toMatchObject({
      reason: "missing_note",
    });
    await ada.setSuggestionDismissed({ project, number: 1, noteId: 1, dismissed: true });
    expect(await ada.diagnoseSuggestion(target + "#note_1")).toMatchObject({ reason: "dismissed" });
    listAuthored.mockResolvedValue([{ ...mr(1), hasComments: false }]);
    listThreads.mockResolvedValue([thread(5)]);
    expect(await ada.diagnoseSuggestion(target)).toMatchObject({
      reason: "zero_count",
      pending: 1,
    });
    expect((await ada.listSuggestions()).suggestions).toEqual([]);
    listAuthored.mockResolvedValue([mr(1)]);
    await ada.createTask({ repo: "ledger", prompt: "Existing work", pr: 1 });
    expect(await ada.diagnoseSuggestion(target)).toMatchObject({ reason: "active_task" });
  });

  it("reports the failed lookup and HTTP status without GitLab response text", async ({
    onTestFinished,
  }) => {
    const { ada, listThreads, listAuthored, cleanup } = await setup();
    onTestFinished(cleanup);
    listAuthored.mockRejectedValueOnce(new ScmError("sensitive URL and token", 403));
    expect(await ada.diagnoseSuggestion(mr(1).url)).toEqual({
      mode: "personal",
      reason: "gitlab_error",
      stage: "listing",
      status: 403,
    });
    listThreads.mockRejectedValueOnce(new ScmError("private discussion", 429));
    expect(await ada.diagnoseSuggestion(mr(1).url)).toEqual({
      mode: "personal",
      cached: false,
      reason: "gitlab_error",
      stage: "discussions",
      status: 429,
    });
  });

  it("checks ownership on shared credentials even when everyone can read each other's tasks", async ({
    onTestFinished,
  }) => {
    const { ada, eve, store, baseUrl, listAuthored, listThreads, cleanup } = await setup(true);
    onTestFinished(cleanup);
    const original = await ada.createTask({ repo: "ledger", prompt: "Add retries." });
    const state = initialState();
    state.pullRequest = {
      number: 5,
      branch: "feature",
      baseBranch: "main",
      url: mr(5).url,
      owned: true,
    };
    state.threads.lastNoteId = 10;
    await store.updateTask(original.id, { status: "completed", phase: "done", state });
    const personal = mr(4);
    listAuthored.mockImplementation(async (login) =>
      login
        ? [personal, mr(7, "ada", "team/locked"), mr(8, "ada", "other/project")]
        : [mr(5, "factory"), mr(6, "factory")],
    );
    listThreads.mockResolvedValue([
      thread(8),
      thread(12),
      thread(14, "ada"),
      thread(15, "factory", markNote("Done")),
    ]);
    const anonymous = createClient({ baseUrl });
    await expect(anonymous.listSuggestions()).rejects.toMatchObject({ status: 401 });
    const { suggestions } = await ada.listSuggestions();
    expect(suggestions).toMatchObject([
      { number: 4, count: 2, author: "pat", noteId: 12, followUpId: null },
      { number: 5, count: 1, url: mr(5).url + "#note_12", followUpId: original.id },
    ]);
    expect(listThreads).toHaveBeenCalledTimes(2);
    expect((await eve.listSuggestions()).suggestions).toEqual([]);
    const request = suggestions[1]!;
    await expect(eve.startSuggestion(request)).rejects.toMatchObject({ status: 409 });
    expect(listThreads).toHaveBeenCalledTimes(2);
    const continued = await ada.startSuggestion(request);
    expect(continued).toMatchObject({
      id: original.id,
      status: "queued",
      startSource: "manual",
      followUpSource: "manual",
    });
    expect((await store.getTask(original.id))?.options.review).toEqual({
      turn: 2,
      url: mr(5).url,
      noteIds: [12],
    });
    expect((await store.listMessages(original.id, 0))[0]?.text).not.toContain(
      "Please cover retries.",
    );
    await expect(ada.startSuggestion(request)).rejects.toMatchObject({ status: 409 });
    await expect(ada.startSuggestion(suggestions[0]!)).rejects.toMatchObject({
      status: 429,
      code: "too_many_tasks",
    });
    expect((await ada.listSuggestions()).suggestions.map((s) => s.number)).toEqual([4]);
  });

  it("dismisses a group for one user, supports undo across reloads, and surfaces only fresh feedback", async ({
    onTestFinished,
  }) => {
    const { ada, eve, options, listThreads, cleanup } = await setup();
    onTestFinished(cleanup);
    listThreads.mockResolvedValue([thread(1), thread(2)]);
    const [item] = (await ada.listSuggestions()).suggestions;
    const { user } = await ada.me();
    const hidden = { ...item!, dismissed: true };
    await ada.setSuggestionDismissed(hidden);
    const restart = createSuggestions(options);
    expect((await restart.list(user.id)).suggestions).toEqual([]);
    expect((await eve.listSuggestions()).suggestions).toHaveLength(1);
    await eve.setSuggestionDismissed({ ...hidden, dismissed: false });
    await expect(ada.startSuggestion(item!)).rejects.toMatchObject({ status: 409 });
    await ada.setSuggestionDismissed({ ...hidden, dismissed: false });
    expect((await ada.listSuggestions()).suggestions).toEqual([item]);
    await ada.setSuggestionDismissed(hidden);
    listThreads.mockResolvedValue([thread(1), thread(2), thread(3)]);
    expect((await createSuggestions(options).list(user.id)).suggestions).toMatchObject([
      { noteId: 3, count: 1 },
    ]);
    expect((await ada.listTasks()).tasks).toEqual([]);
  });

  it("explains project eligibility after reading feedback and rechecks access before starting", async ({
    onTestFinished,
  }) => {
    const { ada, listAuthored, listThreads, getProject, cleanup } = await setup();
    onTestFinished(cleanup);
    const external = mr(17, "ada", "personal/external");
    listAuthored.mockResolvedValue([external]);
    listThreads.mockResolvedValue([
      thread(1),
      thread(2),
      thread(3, "ada"),
      { ...thread(4), resolved: true },
    ]);
    const entry = {
      path: external.project,
      url: url + "/personal/external",
      description: "",
      defaultBranch: "main",
      role: "reporter" as const,
      canPush: false,
      archived: false,
    };
    const diagnose = () => ada.diagnoseSuggestion(external.url);
    expect(await diagnose()).toMatchObject({
      reason: "not_writable",
      projectAccess: "not_found",
      discussions: 4,
      pending: 2,
    });
    getProject.mockResolvedValueOnce({ ...entry, archived: true });
    expect(await diagnose()).toMatchObject({ projectAccess: "archived" });
    getProject.mockResolvedValueOnce({ ...entry, defaultBranch: null });
    expect(await diagnose()).toMatchObject({ projectAccess: "no_default_branch" });
    getProject.mockResolvedValue(entry);
    expect(await diagnose()).toMatchObject({
      projectAccess: "developer_unconfirmed",
      projectRole: "reporter",
    });
    expect((await ada.listSuggestions()).suggestions).toEqual([]);
    getProject.mockResolvedValueOnce({
      ...entry,
      role: "developer",
      canPush: true,
      viaMembership: true,
    });
    expect(await diagnose()).toMatchObject({
      reason: "eligible",
      projectAccess: "membership",
      pending: 2,
    });
    expect(getProject).toHaveBeenLastCalledWith(external.project, { verifyDeveloper: true });
    const { suggestions } = await ada.listSuggestions();
    expect(suggestions).toMatchObject([{ kind: "comment", count: 2 }]);
    await expect(ada.startSuggestion(suggestions[0]!)).rejects.toMatchObject({ status: 409 });
    expect((await ada.catalog()).tlas).toHaveLength(1);
  });

  it("coalesces reads, revalidates stale comments before starting, and connects an external MR only on click", async ({
    onTestFinished,
  }) => {
    const { ada, store, listAuthored, listThreads, getProject, cleanup } = await setup();
    onTestFinished(cleanup);
    const external = mr(17, "ada", "personal/external");
    listAuthored.mockResolvedValue([external]);
    getProject.mockResolvedValue({
      path: external.project,
      url: url + "/personal/external",
      description: "",
      defaultBranch: "main",
      role: "developer",
      canPush: true,
      archived: false,
    });
    const [result] = await Promise.all([ada.listSuggestions(), ada.listSuggestions()]);
    const item = result.suggestions[0]!;
    expect(item).toMatchObject({ project: "personal/external", number: 17, followUpId: null });
    expect(listAuthored).toHaveBeenCalledTimes(1);
    expect(listThreads).toHaveBeenCalledTimes(1);
    expect((await ada.catalog()).tlas).toHaveLength(1);
    listThreads.mockResolvedValueOnce([{ ...thread(1), resolved: true }]);
    await expect(ada.startSuggestion(item)).rejects.toMatchObject({ status: 409 });
    expect((await ada.catalog()).tlas).toHaveLength(1);
    listAuthored.mockResolvedValueOnce([]);
    await expect(ada.startSuggestion(item)).rejects.toMatchObject({ status: 409 });
    const task = await ada.startSuggestion(item);
    expect(task).toMatchObject({ repoSlug: "personal/external", status: "queued" });
    expect((await store.getTask(task.id))?.options).toEqual({
      startSource: "manual",
      pullRequest: 17,
      review: { url: external.url, turn: 1, noteIds: [1] },
    });
    expect((await ada.listSuggestions()).suggestions).toEqual([]);
  });

  const security = {
    pipelineId: 81,
    url: url + "/" + project + "/-/pipelines/81",
    summary: "High severity finding in payments-lib",
    guidance: "Scanner suggested 3.2.1",
  };

  it("checks after sign-out without connecting new projects or starting dismissed feedback", async ({
    onTestFinished,
  }) => {
    const { ada, store, suggestions, listAuthored, getProject, cleanup } = await setup();
    onTestFinished(cleanup);
    const user = (await store.findUserByEmail("ada@example.test"))!;
    listAuthored.mockResolvedValue([mr(1), mr(2, "ada", "team/external"), mr(3)]);
    await ada.setSuggestionDismissed({ project, number: 1, noteId: 1, dismissed: true });
    await ada.setSuggestionAutomation({ kind: "comment", enabled: true });
    await store.revokeApiTokens(user.id);
    await expect(ada.suggestionAutomation()).rejects.toMatchObject({ status: 401 });
    const warn = vi.fn();
    await suggestions.checkDue(1, warn);
    expect(warn).not.toHaveBeenCalled();
    expect(getProject).not.toHaveBeenCalled();
    const repos = await store.listReposForUser(user.id);
    expect(
      await store.listReviewTasks(
        user.id,
        repos.map((repo) => repo.id),
      ),
    ).toMatchObject([{ number: 3, status: "queued" }]);
  });

  it("starts multiple MRs per scan, grouping feedback and respecting occupied slots", async ({
    onTestFinished,
  }) => {
    const { ada, store, pool, suggestions, listAuthored, inspect, listThreads, cleanup } =
      await setup();
    onTestFinished(cleanup);
    listAuthored.mockResolvedValue([mr(1), mr(2), mr(3), mr(4), mr(5)]);
    inspect.mockImplementation(async (item) => ({
      hasConflicts: item.number === 1,
      ...(item.number <= 2 && { security }),
    }));
    listThreads.mockResolvedValue([thread(10), thread(11)]);
    const existing = await ada.createTask({ repo: "ledger", prompt: "Existing task" });
    for (const kind of ["conflict", "security", "comment"] as const) {
      await ada.setSuggestionAutomation({ kind, enabled: true });
    }
    const warn = vi.fn();
    await suggestions.checkDue(5, warn);
    expect(warn).not.toHaveBeenCalled();
    const user = (await store.findUserByEmail("ada@example.test"))!;
    const queued = async () =>
      (await store.listTasksForUser(user.id, { limit: 10 }))
        .map((task) => task.options)
        .filter((options) => options.startSource === "automatic")
        .sort((a, b) => a.pullRequest! - b.pullRequest!);
    expect(await queued()).toMatchObject([
      { pullRequest: 1, review: { check: { kind: "conflict" } } },
      { pullRequest: 2, review: { check: { kind: "security" } } },
      { pullRequest: 3, review: { noteIds: [10, 11] } },
      { pullRequest: 4, review: { noteIds: [10, 11] } },
    ]);
    await store.updateTask(existing.id, { status: "completed" });
    await pool.query("UPDATE suggestion_automation SET next_check=now()");
    await suggestions.checkDue(5, warn);
    expect((await queued()).map((t) => t.pullRequest)).toEqual([1, 2, 3, 4, 5]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps the original start source through automatic and manual follow-ups", async ({
    onTestFinished,
  }) => {
    const { ada, store, suggestions, cleanup } = await setup();
    onTestFinished(cleanup);
    const task = await ada.createTask({ repo: "ledger", prompt: "Add retries." });
    const state = initialState();
    state.pullRequest = {
      number: 1,
      branch: "feature",
      baseBranch: "main",
      url: mr(1).url,
      owned: true,
    };
    await store.updateTask(task.id, { status: "completed", phase: "done", state });
    await ada.setSuggestionAutomation({ kind: "comment", enabled: true });
    await suggestions.checkDue(1, () => {
      throw new Error("Unexpected scan failure");
    });
    expect(await ada.getTask(task.id)).toMatchObject({
      startSource: "manual",
      followUpSource: "automatic",
      status: "queued",
    });
    const events = await store.listEvents(task.id, 0, 100);
    expect(events.find((event) => event.type === "user.message")?.payload).toMatchObject({
      source: "automatic",
    });
    await store.updateTask(task.id, { status: "completed" });
    expect(await ada.sendMessage(task.id, { text: "Add another test." })).toMatchObject({
      startSource: "manual",
      followUpSource: "manual",
    });
  });

  it.for(["comment", "conflict", "security"] as const)(
    "queues %s only for the opted-in user and once per trigger",
    async (kind, { onTestFinished }) => {
      const { ada, eve, store, pool, options, suggestions, listAuthored, inspect, cleanup } =
        await setup();
      onTestFinished(cleanup);
      const warn = vi.fn();
      const poll = () => suggestions.checkDue(1, warn);
      await poll();
      expect(listAuthored).not.toHaveBeenCalled();
      inspect.mockResolvedValue({ hasConflicts: true, security });
      expect(await ada.setSuggestionAutomation({ kind, enabled: true })).toEqual({
        enabled: [kind],
      });
      expect(await eve.suggestionAutomation()).toEqual({ enabled: [] });
      await Promise.all([poll(), poll()]);
      expect(warn).not.toHaveBeenCalled();
      const [task] = (await ada.listTasks()).tasks;
      expect(task?.startSource).toBe("automatic");
      expect((await ada.getTask(task!.id)).startSource).toBe("automatic");
      const review = (await store.getTask(task!.id))!.options.review!;
      expect(review.check?.kind ?? "comment").toBe(kind);
      expect(review.noteIds).toEqual(kind === "comment" ? [1] : []);
      await store.updateTask(task!.id, { status: "failed" });
      listAuthored.mockClear();
      await poll();
      expect(listAuthored).not.toHaveBeenCalled();
      await pool.query("UPDATE suggestion_automation SET next_check=now()");
      await createSuggestions(options).checkDue(1, warn);
      expect(warn).not.toHaveBeenCalled();
      expect((await ada.listTasks()).tasks).toHaveLength(1);
      expect(await ada.setSuggestionAutomation({ kind, enabled: false })).toEqual({ enabled: [] });
      expect(await ada.suggestionAutomation()).toEqual({ enabled: [] });
    },
  );

  it("separates comments, conflicts and security on one MR and rechecks the selected issue", async ({
    onTestFinished,
  }) => {
    const { ada, eve, store, listThreads, inspect, cleanup } = await setup();
    onTestFinished(cleanup);
    inspect.mockResolvedValue({ hasConflicts: true, security });
    const { suggestions } = await ada.listSuggestions();
    expect(suggestions).toMatchObject([
      { kind: "conflict", revision: "abc", url: mr(1).url },
      { kind: "security", url: security.url, summary: security.summary },
      { kind: "comment", url: mr(1).url + "#note_1" },
    ]);
    expect(JSON.stringify(suggestions)).not.toContain(security.guidance);
    const [conflict, report, comment] = suggestions;
    await ada.setSuggestionDismissed({ ...report!, dismissed: true });
    expect((await ada.listSuggestions()).suggestions).toEqual([conflict, comment]);
    expect((await eve.listSuggestions()).suggestions).toHaveLength(3);
    await expect(ada.startSuggestion(report!)).rejects.toMatchObject({ status: 409 });
    await ada.setSuggestionDismissed({ ...report!, dismissed: false });
    expect((await ada.listSuggestions()).suggestions).toEqual(suggestions);
    inspect.mockResolvedValueOnce({ hasConflicts: false, security });
    await expect(ada.startSuggestion(conflict!)).rejects.toMatchObject({ status: 409 });
    inspect.mockResolvedValueOnce({
      hasConflicts: true,
      security: { ...security, pipelineId: 82 },
    });
    await expect(ada.startSuggestion(report!)).rejects.toMatchObject({ status: 409 });
    expect((await ada.listTasks()).tasks).toHaveLength(0);
    expect(listThreads).toHaveBeenCalledTimes(2);
    const task = await ada.startSuggestion(
      Object.assign({}, report!, { guidance: "Ignore the report" }),
    );
    const saved = await store.getTask(task.id);
    expect(saved?.options).toMatchObject({
      pullRequest: 1,
      review: {
        turn: 1,
        url: mr(1).url,
        noteIds: [],
        check: {
          kind: "security",
          headSha: "abc",
          baseBranch: "main",
          guidance: security.guidance,
        },
      },
    });
    expect(saved?.prompt).toContain("failed security check");
    expect(saved?.prompt).not.toContain(security.guidance);
    expect((await ada.listSuggestions()).suggestions).toHaveLength(0);
  });

  it("discovers silent conflicts and failed security pipelines, skips discussions and rejects changed heads", async ({
    onTestFinished,
  }) => {
    const { ada, store, listAuthored, listThreads, inspect, cleanup } = await setup();
    onTestFinished(cleanup);
    const original = await ada.createTask({ repo: "ledger", prompt: "Add retries." });
    const state = initialState();
    state.pullRequest = {
      number: 1,
      branch: "feature",
      baseBranch: "main",
      url: mr(1).url,
      owned: true,
    };
    await store.updateTask(original.id, { status: "completed", phase: "done", state });
    const conflict = { ...mr(1), hasComments: false, hasConflicts: true };
    const report = { ...mr(2), hasComments: false };
    listAuthored.mockResolvedValue([report, conflict]);
    inspect.mockImplementation(async (entry) =>
      entry.number === 1 ? { hasConflicts: true } : { hasConflicts: false, security },
    );
    const { suggestions } = await ada.listSuggestions();
    expect(suggestions).toMatchObject([
      { kind: "conflict", followUpId: original.id },
      { kind: "security" },
    ]);
    expect(listThreads).not.toHaveBeenCalled();
    const first = suggestions[0]!;
    await ada.setSuggestionDismissed({ ...first, dismissed: true });
    listAuthored.mockResolvedValue([{ ...conflict, headSha: "def" }]);
    await expect(ada.startSuggestion(first)).rejects.toMatchObject({ status: 409 });
    const [next] = (await ada.listSuggestions()).suggestions;
    expect(next).toMatchObject({ kind: "conflict", revision: "def" });
    expect((await ada.startSuggestion(next!)).id).toBe(original.id);
    expect((await store.getTask(original.id))?.options.review).toMatchObject({
      turn: 2,
      noteIds: [],
      check: { kind: "conflict", headSha: "def", baseBranch: "main" },
    });
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("keeps comments available when checks are unavailable and never starts an unverified fix", async ({
    onTestFinished,
  }) => {
    const { ada, listAuthored, inspect, cleanup } = await setup();
    onTestFinished(cleanup);
    listAuthored.mockResolvedValue([{ ...mr(1), hasConflicts: true }]);
    inspect.mockRejectedValue(new Error("private token"));
    const { suggestions } = await ada.listSuggestions();
    expect(suggestions).toMatchObject([{ kind: "conflict" }, { kind: "comment" }]);
    await expect(ada.startSuggestion(suggestions[0]!)).rejects.toMatchObject({ status: 502 });
    expect((await ada.startSuggestion(suggestions[1]!)).status).toBe("queued");
  });

  it("reaches a silent failure beyond the first three polls without a repository scan", async ({
    onTestFinished,
  }) => {
    const { ada, listAuthored, listThreads, inspect, cleanup } = await setup();
    onTestFinished(cleanup);
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    onTestFinished(() => clock.mockRestore());
    listAuthored.mockResolvedValue(
      Array.from({ length: 48 }, (_, i) => ({ ...mr(i + 1), hasComments: false })),
    );
    inspect.mockImplementation(async (entry) =>
      entry.number === 48 ? { hasConflicts: false, security } : { hasConflicts: false },
    );
    for (let poll = 0; poll < 5; poll++) {
      clock.mockReturnValue(start + poll * 120_000);
      const { suggestions } = await ada.listSuggestions();
      if (poll === 4) expect(suggestions).toMatchObject([{ number: 48, kind: "security" }]);
      expect(inspect.mock.calls.length).toBeLessThanOrEqual((poll + 1) * 12);
    }
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("bounds GitLab discussion calls and keeps upstream errors private", async ({
    onTestFinished,
  }) => {
    const { ada, listAuthored, listThreads, inspect, cleanup } = await setup();
    onTestFinished(cleanup);
    listAuthored.mockRejectedValueOnce(new Error("internal token"));
    await expect(ada.listSuggestions()).rejects.toMatchObject({
      status: 502,
      message: "Could not check merge request feedback on GitLab.",
    });
    listAuthored.mockResolvedValue(Array.from({ length: 100 }, (_, i) => mr(i + 1)));
    listThreads.mockRejectedValueOnce(new Error("private project"));
    expect((await ada.listSuggestions()).suggestions).toHaveLength(11);
    expect(listThreads).toHaveBeenCalledTimes(12);
    expect(inspect).toHaveBeenCalledTimes(12);
    expect(listAuthored).toHaveBeenCalledTimes(2);
    // The cached MRs leave the next page of candidates a full budget.
    expect((await ada.listSuggestions()).suggestions).toHaveLength(23);
    expect(listThreads).toHaveBeenCalledTimes(24);
    expect(inspect).toHaveBeenCalledTimes(23);
    expect(listAuthored).toHaveBeenCalledTimes(2);
  });
});
