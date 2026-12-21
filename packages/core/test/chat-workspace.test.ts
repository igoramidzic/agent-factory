import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  content,
  draftDiff,
  initialState,
  managedWorkspaceRoute,
  managedWorkspaces,
  overlay,
  propose,
  RUNNER_CALLS,
  type ExecutionRequest,
  type WorkspaceRoute,
} from "../src";
import { InMemoryStore } from "../src/testing";

const original = { provider: "git" as const, ref: "main", sha: "a".repeat(40) };
function fixture(gitlabDraftsOnly = false) {
  const base = gitlabDraftsOnly ? { ...original, provider: "gitlab" as const } : original;
  const store = new InMemoryStore();
  const team = store.addTla("DEV", "Development");
  const repo = store.addRepo(team, "checkout", "team/checkout", { scmProvider: base.provider });
  const task = store.addTask(store.addUser("dev@example.com"), "Fix checkout", {
    workflow: "conversation",
  });
  task.repoId = repo.id;
  task.tlaId = team.id;
  task.state = { ...initialState(), baseSha: base.sha, baseBranch: base.ref };
  const draft = content(base, randomUUID(), [
    { path: "app.ts", before: null, after: "const value = 1;\n", mode: "100644" },
  ]);
  const snapshot = {
    revision: base,
    tree: async () => ({ entries: [], truncated: false }),
    blob: async () => Buffer.from(""),
  };
  const access = {
    authorize: vi.fn(async () => {}),
    open: vi.fn(async () => snapshot),
    resolve: vi.fn(async () => base),
  };
  const workingDraft = vi.fn(async () => ({
    repo,
    draft,
    recovery: false,
    attempt: true,
    diff: async () => draftDiff(draft.files),
  }));
  const provider = managedWorkspaces({
    repositories: () => access,
    workingDraft,
    execution: !gitlabDraftsOnly,
    gitlabDraftsOnly,
    editing: true,
  });
  const cancel = new AbortController();
  const open = () => provider.open(task, { receipts: [] }, cancel.signal);
  const command: ExecutionRequest = {
    revision: base,
    draftRevision: draft.id,
    digest: draft.digest,
    operation: { command: "npm test", cwd: ".", timeoutSeconds: 30 },
    toolCallId: "verify",
  };
  return { open, cancel, task, access, workingDraft, snapshot, command, draft, repo, base };
}

it("allows dev commands on readable GitLab projects without granting edits", async () => {
  for (const gitlab of [true, false]) {
    const { task, workingDraft, command, access, repo } = fixture(gitlab);
    repo.readOnly = true;
    const open = (devProcessRepos: "gitlab:readable" | string[]) =>
      managedWorkspaces({
        workingDraft,
        repositories: () => access,
        execution: true,
        editing: true,
        devProcessRepos,
      }).open(task, { receipts: [] }, new AbortController().signal);
    expect((await open([repo.slug])).tools.execution.enabled).toBe(false);
    const workspace = await open("gitlab:readable");
    expect(workspace.tools.execution.enabled).toBe(gitlab);
    expect(workspace.tools.drafts.editable).toBe(false);
    await workspace.tools.repository!.open();
    if (gitlab) expect(await workspace.executionHead(command)).toBe(command.revision.sha);
    await expect(async () => workspace.draftHead(command.revision)).rejects.toThrow();
  }
});

it("keeps edits available when a dev command is outside the project or offline", async () => {
  const { task, workingDraft, command, access, repo } = fixture(true);
  const open = (slug: string) =>
    managedWorkspaces({
      workingDraft,
      repositories: () => access,
      execution: true,
      editing: true,
      devProcessRepos: slug === "gitlab:readable" ? slug : [slug],
    }).open(task, { receipts: [] }, new AbortController().signal);
  expect((await open(repo.slug)).tools.execution.enabled).toBe(true);
  const other = await open(repo.slug + "-fork");
  expect(other.tools.execution.enabled).toBe(false);
  expect(other.tools.drafts.editable).toBe(true);
  await expect(async () => other.executionHead(command)).rejects.toThrow();
  task.environment = {
    id: randomUUID(),
    name: "Offline",
    version: 1,
    profile: "auto",
    repositories: [{ tla: "DEV", repo: "checkout" }],
    dependencyAccess: "offline",
  };
  expect((await open("gitlab:readable")).tools.execution.enabled).toBe(false);
  const offline = await open(repo.slug);
  expect(offline.tools.execution.enabled).toBe(false);
  expect(offline.tools.drafts.editable).toBe(true);
  await expect(async () => offline.executionHead(command)).rejects.toThrow();
});

it("permits pinned GitLab edits without ever handing off a shell command", async () => {
  const { open, command, draft, base } = fixture(true);
  const workspace = await open();
  const snapshot = await workspace.tools.repository!.open();
  expect(workspace.tools.execution.enabled).toBe(false);
  expect(workspace.tools.drafts.editable).toBe(true);
  await expect(async () => workspace.executionHead(command)).rejects.toThrow();
  const edit = {
    edits: [{ action: "replace" as const, path: "app.ts", old_text: "1", new_text: "2" }],
  };
  const proposal = await propose(snapshot, draft, edit, randomUUID());
  expect(
    await workspace.executionHead({
      ...command,
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      edit,
      proposal,
    }),
  ).toBe(base.sha);
});

it("binds reads, diff, edits and checks to the same chat, revision and overlay", async () => {
  const { open, task, command, draft, access, base } = fixture();
  const workspace = await open();
  expect(workspace.id).toBe(task.id);
  expect(workspace.route).toEqual(managedWorkspaceRoute);
  const { drafts, repository } = workspace.tools;
  const source = await repository!.open();
  const view = overlay(source, drafts.current!);
  const entry = (await view.tree("", true)).entries[0]!;
  expect(Buffer.from(await view.blob(entry.id)).toString()).toBe(draft.files[0]!.after);
  expect((await drafts.diff(null))[0]?.diff).toContain("+const value = 1;");
  const edit = {
    edits: [
      {
        action: "replace" as const,
        path: entry.path,
        old_text: "1",
        new_text: "2",
      },
    ],
  };
  const proposal = await propose(source, drafts.current, edit, randomUUID());
  expect(proposal.files[0]?.after).toBe("const value = 2;\n");
  expect(await workspace.executionHead({ ...command, edit, proposal })).toBe(base.sha);
  expect(await workspace.executionHead(command)).toBe(base.sha);
  expect(await workspace.draftHead(base)).toBe(base.sha);
  expect(access.authorize).toHaveBeenCalledTimes(3);
  for (const stale of [
    { revision: { ...base, sha: "b".repeat(40) } },
    { revision: { ...base, ref: "other" } },
    { digest: proposal.digest },
    { draftRevision: proposal.id },
  ])
    await expect(async () => workspace.executionHead({ ...command, ...stale })).rejects.toThrow();
  expect(access.resolve).toHaveBeenCalledTimes(3);
});

it("rejects changed pins, recovery edits and cancelled command handoffs", async () => {
  const { open, access, snapshot, workingDraft, cancel, command, base } = fixture();
  const active = await workingDraft();
  workingDraft.mockResolvedValue({ ...active, recovery: true });
  const workspace = await open();
  access.open.mockResolvedValueOnce({ ...snapshot, revision: { ...base, sha: "f".repeat(40) } });
  await expect(workspace.tools.repository!.open()).rejects.toThrow();
  await workspace.tools.repository!.open();
  expect(workspace.tools.drafts.editable).toBe(false);
  await expect(async () => workspace.draftHead(base)).rejects.toThrow();
  cancel.abort();
  await expect(async () => workspace.executionHead(command)).rejects.toThrow();
  expect(access.resolve).not.toHaveBeenCalled();
});

it("rejects an unsupported device before accessing a draft or allowing a worker claim", async () => {
  const { task, open, workingDraft } = fixture();
  const future = { target: "device", strategy: "worktree" };
  task.workspaceRoute = future as unknown as WorkspaceRoute;
  await expect(open()).rejects.toThrow();
  expect(workingDraft).not.toHaveBeenCalled();
  const claim = (workspaceRoutes?: unknown[]) =>
    RUNNER_CALLS.claimWork.safeParse({
      leaseMs: 1000,
      limits: { max: 2, perUser: 1, workspaceRoutes },
    }).success;
  expect(claim()).toBe(true);
  expect(claim([])).toBe(true);
  expect(claim([managedWorkspaceRoute])).toBe(true);
  expect(claim([future])).toBe(false);
  expect(claim([{ ...managedWorkspaceRoute, deviceId: "unknown" }])).toBe(false);
});
