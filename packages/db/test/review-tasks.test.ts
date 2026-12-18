import type { Repo, StartReviewTaskInput } from "@af/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncCatalog } from "../src/index";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { config, seedUser } from "./helpers";

describe.skipIf(!hasTestDatabase)("review tasks", () => {
  let db: TestDatabase;
  let repo: Repo;
  let other: Repo;

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const root = (await db.store.findUserByEmail("root@example.com"))!;
    const repos = await db.store.listReposForUser(root.id);
    repo = repos.find((r) => r.name === "ledger")!;
    other = repos.find((r) => r.name === "site")!;
  });
  afterAll(async () => db.cleanup());

  const request = (requesterId: string, number: number): StartReviewTaskInput => ({
    requesterId,
    repo,
    number,
    review: {
      url: `https://gitlab.example.com/acme/ledger/-/merge_requests/${number}`,
      noteIds: [28],
    },
    prompt: "Address the review feedback.",
    title: "Review feedback",
    followUpId: null,
  });

  it("keeps dismissals private and lets undo restore the previous note for just one MR", async () => {
    const user = await seedUser(db, "dismiss@example.com");
    const peer = await seedUser(db, "peer@example.com");
    const first = { project: "acme/team/app", number: 4, noteId: 25 };
    const latest = { ...first, noteId: 4_000_000_001 };
    const another = { ...first, number: 5, noteId: 66 };
    const projects = ["Acme/Team/App"];
    const list = () => db.store.dismissedSuggestions(user.id, projects);
    for (const note of [first, latest, latest, another, { ...first, project: "acme/other" }]) {
      await db.store.setSuggestionDismissed(user.id, { ...note, dismissed: true });
    }
    expect(await db.store.dismissedSuggestions(user.id, [])).toEqual([]);
    expect(await db.store.dismissedSuggestions(peer.id, projects)).toEqual([]);
    await db.store.setSuggestionDismissed(peer.id, { ...latest, dismissed: false });
    expect(await list()).toEqual(expect.arrayContaining([latest, another]));
    expect(await list()).toHaveLength(2);
    const undo = { ...latest, project: "ACME/team/App", dismissed: false };
    await db.store.setSuggestionDismissed(user.id, undo);
    await db.store.setSuggestionDismissed(user.id, undo);
    expect(await list()).toEqual(expect.arrayContaining([first, another]));
    await db.store.setSuggestionDismissed(user.id, { ...first, dismissed: false });
    expect(await list()).toEqual([another]);
  });

  it("dismisses each check revision independently from feedback and other users", async () => {
    const user = await seedUser(db, "checks@example.com");
    const peer = await seedUser(db, "other-checks@example.com");
    const mr = { project: "acme/app", number: 5 };
    const note = { ...mr, noteId: 19 };
    const conflict = { ...mr, kind: "conflict" as const, revision: "19" };
    const security = { ...mr, kind: "security" as const, revision: "19" };
    const previous = { ...security, revision: "18" };
    const another = { ...security, number: 6 };
    const list = () => db.store.dismissedSuggestions(user.id, ["Acme/App"]);
    await db.store.setSuggestionDismissed(user.id, { ...note, kind: "comment", dismissed: true });
    for (const check of [
      security,
      security,
      conflict,
      previous,
      another,
      { ...security, project: "acme/other" },
    ]) {
      await db.store.setSuggestionDismissed(user.id, { ...check, dismissed: true });
    }
    expect(await db.store.dismissedSuggestions(peer.id, [mr.project])).toEqual([]);
    await db.store.setSuggestionDismissed(peer.id, { ...security, dismissed: false });
    const all = await list();
    expect(all).toHaveLength(5);
    expect(all).toEqual(expect.arrayContaining([note, conflict, security, previous, another]));
    const undo = { ...security, project: "ACME/app", dismissed: false };
    await db.store.setSuggestionDismissed(user.id, undo);
    await db.store.setSuggestionDismissed(user.id, undo);
    await db.store.setSuggestionDismissed(user.id, { ...note, dismissed: false });
    const remaining = await list();
    expect(remaining).toHaveLength(3);
    expect(remaining).toEqual(expect.arrayContaining([conflict, previous, another]));
  });

  it("lists only this user's targeted tasks in the requested repositories, newest first", async () => {
    const user = await seedUser(db, "targets@example.com", true);
    const input = request(user.id, 1);
    const task = { requesterId: user.id, repo, prompt: "task", title: "task", options: {} };
    const legacy = await db.store.createTask(task);
    await db.store.updateTask(legacy.id, {
      status: "completed",
      phase: "done",
      result: {
        kind: "pull_request",
        number: 1,
        url: input.review.url,
        branch: "work",
        draft: false,
        reviewerRequested: null,
      },
    });
    const targeted = { ...task, options: { pullRequest: 2 } };
    const queued = await db.store.createTask(targeted);
    await db.store.createTask(task);
    await db.store.createTask({ ...targeted, repo: other });
    await db.store.createTask({
      ...targeted,
      requesterId: (await seedUser(db, "else@example.com")).id,
    });
    expect(await db.store.listReviewTasks(user.id, [])).toEqual([]);
    expect(await db.store.listReviewTasks(user.id, [repo.id])).toEqual([
      {
        id: queued.id,
        repoId: repo.id,
        number: 2,
        status: "queued",
        owned: false,
        url: null,
        lastNoteId: 0,
      },
      {
        id: legacy.id,
        repoId: repo.id,
        number: 1,
        status: "completed",
        owned: true,
        url: input.review.url,
        lastNoteId: 0,
      },
    ]);
    const url = request(user.id, 3).review.url;
    await db.store.updateTask(legacy.id, {
      phase: "implement",
      status: "running",
      state: {
        pullRequest: { number: 3, url, owned: false },
        threads: { lastNoteId: 4_000_000_001 },
      },
    });
    expect((await db.store.listReviewTasks(user.id, [repo.id]))[0]).toMatchObject({
      id: legacy.id,
      number: 3,
      url,
      owned: false,
      lastNoteId: 4_000_000_001,
    });
    await expect(db.store.startReviewTask(request(user.id, 3))).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("queues one task on the existing merge request when two clicks arrive together", async () => {
    const input = request((await seedUser(db, "new@example.com", true)).id, 5);
    const results = await Promise.allSettled([
      db.store.startReviewTask(input),
      db.store.startReviewTask(input),
    ]);
    expect(results.filter((r) => r.status === "rejected")).toMatchObject([
      { reason: { code: "conflict" } },
    ]);
    const [task] = await db.store.listTasksForUser(input.requesterId, { limit: 10 });
    expect(task).toMatchObject({
      status: "queued",
      repoId: repo.id,
      prompt: input.prompt,
      title: input.title,
      state: { hasOpeningTitle: true },
      options: { pullRequest: 5, review: { ...input.review, turn: 1 } },
    });
    expect((await db.store.listEvents(task!.id, 0, 10)).map((event) => event.type)).toEqual([
      "task.created",
      "repo.resolved",
    ]);
    await db.store.requestInput(task!.id, {
      kind: "escalation",
      question: "Continue?",
      options: [],
      details: {},
    });
    await expect(db.store.startReviewTask(input)).rejects.toMatchObject({ code: "conflict" });
  });

  it("continues only a matching completed task and binds the feedback to the next turn", async () => {
    const user = await seedUser(db, "continue@example.com", true);
    const original = await db.store.createTask({
      requesterId: user.id,
      repo,
      prompt: "task",
      title: "task",
      options: { maxReviewRounds: 2 },
    });
    const input = { ...request(user.id, 8), followUpId: original.id };
    const state = { turn: 3, pullRequest: { number: 8, url: input.review.url, owned: true } };
    await db.store.updateTask(original.id, { status: "failed", state });
    await expect(db.store.startReviewTask(input)).rejects.toMatchObject({ code: "conflict" });
    await db.store.updateTask(original.id, { status: "completed", phase: "done" });
    for (const mismatch of [
      { requesterId: (await seedUser(db, "intruder@example.com", true)).id },
      { number: 9 },
      { repo: other },
      { review: { ...input.review, url: "https://gitlab.example.com/different" } },
    ]) {
      await expect(db.store.startReviewTask({ ...input, ...mismatch })).rejects.toMatchObject({
        code: "conflict",
      });
    }
    expect(await db.store.listMessages(original.id, 0)).toEqual([]);
    const results = await Promise.allSettled([
      db.store.startReviewTask(input),
      db.store.startReviewTask(input),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toMatchObject([
      {
        value: {
          id: original.id,
          status: "queued",
          options: { maxReviewRounds: 2, review: { ...input.review, turn: 4 } },
        },
      },
    ]);
    expect(await db.store.listMessages(original.id, 0)).toMatchObject([
      { text: input.prompt, steer: false },
    ]);
    expect(
      (await db.store.listEvents(original.id, 0, 10)).slice(-2).map((event) => event.type),
    ).toEqual(["user.message", "task.status"]);
  });

  it("replaces the previous turn's check context when another check starts", async () => {
    const input = request((await seedUser(db, "revision@example.com", true)).id, 12);
    const { url } = input.review;
    const security = {
      kind: "security" as const,
      headSha: "aa",
      baseBranch: "main",
      guidance: "Prior finding",
    };
    const task = await db.store.startReviewTask({
      ...input,
      review: { url, noteIds: [], check: security },
    });
    expect(task.options.review).toEqual({ url, noteIds: [], turn: 1, check: security });
    await db.store.updateTask(task.id, {
      status: "completed",
      phase: "done",
      state: { turn: 1, pullRequest: { number: 12, url, owned: false } },
    });
    const conflict = { kind: "conflict" as const, headSha: "bb", baseBranch: "main" };
    const updated = await db.store.startReviewTask({
      ...input,
      followUpId: task.id,
      review: { url, noteIds: [], check: conflict },
    });
    expect(updated.options.review).toEqual({ url, noteIds: [], turn: 2, check: conflict });
  });

  it("does not exceed the user's last task slot across concurrent suggestions", async () => {
    const user = await seedUser(db, "limit@example.com", true);
    const start = (number: number) =>
      db.store.startReviewTask({ ...request(user.id, number), maxActiveTasks: 1 });
    const results = await Promise.allSettled([start(1), start(2)]);
    expect(results.filter((r) => r.status === "rejected")).toMatchObject([
      { reason: { code: "too_many_tasks" } },
    ]);
    expect(await db.store.countActiveTasks(user.id)).toBe(1);
  });

  it("rechecks repository access, identity and write policy at start", async () => {
    const user = await seedUser(db, "access@example.com");
    await expect(db.store.startReviewTask(request(user.id, 1))).rejects.toMatchObject({
      code: "conflict",
    });
    const admin = await seedUser(db, "admin@example.com", true);
    const readOnly = (await db.store.listReposForUser(admin.id)).find((r) => r.readOnly)!;
    for (const stale of [readOnly, { ...repo, slug: "another/project" }]) {
      await expect(
        db.store.startReviewTask({ ...request(admin.id, 1), repo: stale }),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    expect(await db.store.countActiveTasks(admin.id)).toBe(0);
  });
});
