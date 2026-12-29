import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  content,
  draftDiff,
  initialState,
  managedWorkspaces,
  overlay,
  propose,
  type ExecutionRequest,
  type Repo,
  type Task,
} from "../src";

const original = { provider: "git" as const, ref: "main", sha: "a".repeat(40) };
function fixture(gitlab = false) {
  const base = gitlab ? { ...original, provider: "gitlab" as const } : original;
  const repo: Repo = {
    id: randomUUID(),
    tlaId: randomUUID(),
    tlaKey: "DEV",
    name: "checkout",
    slug: "team/checkout",
    scmProvider: base.provider,
    description: "",
    aliases: [],
    readOnly: false,
  };
  const now = new Date();
  const task: Task = {
    id: randomUUID(),
    requesterId: randomUUID(),
    tlaId: repo.tlaId,
    repoId: repo.id,
    prompt: "Fix checkout",
    title: "Fix checkout",
    status: "running",
    phase: "resolve",
    options: { workflow: "conversation" },
    state: { ...initialState(), baseSha: base.sha, baseBranch: base.ref },
    result: null,
    error: null,
    cancelRequested: false,
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    finishedAt: null,
  };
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
    others: [],
    diff: async () => draftDiff(draft.files),
  }));
  const provider = managedWorkspaces({
    repositories: () => access,
    workingDraft,
    shell: !gitlab,
    publishes: (provider) => provider === base.provider,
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

it.each([true, false])(
  "allows edits and checks wherever the chat can read, and publishes only with push access (GitLab %s)",
  async (gitlab) => {
    const { task, workingDraft, command, access, repo } = fixture(gitlab);
    repo.readOnly = true;
    const workspace = await managedWorkspaces({
      workingDraft,
      repositories: () => access,
      shell: true,
      publishes: () => true,
    }).open(task, { receipts: [] }, new AbortController().signal);
    expect(workspace.tools.execution.enabled).toBe(true);
    expect(workspace.tools.drafts).toMatchObject({
      editable: true,
      publishable: false,
      readOnly: true,
    });
    await workspace.tools.repository!.open();
    expect(await workspace.executionHead(command)).toBe(command.revision.sha);
    expect(await workspace.draftHead(command.revision)).toBe(command.revision.sha);
  },
);
it.each([true, false])(
  "takes work into every repository the chat can open (shell %s)",
  async (shell) => {
    const { task, workingDraft, access, base } = fixture();
    const others = [
      { id: randomUUID(), name: "ui", readOnly: false },
      { id: randomUUID(), name: "docs", readOnly: true },
      { id: randomUUID(), name: "gone" },
    ];
    task.options.contextRepos = others.map(({ id, name }) => ({
      id,
      tlaId: task.tlaId!,
      tla: "DEV",
      repo: name,
      slug: "dev/" + name,
      revision: base,
    }));
    const working = await workingDraft();
    const { tools } = await managedWorkspaces({
      workingDraft: async () => ({
        ...working,
        others: others.flatMap(({ id, readOnly }) =>
          readOnly === undefined ? [] : [{ id, readOnly }],
        ),
      }),
      repositories: () => access,
      shell,
      publishes: () => true,
    }).open(task, { receipts: [] }, new AbortController().signal);
    expect(tools.contextRepositories).toMatchObject([
      { name: "DEV/ui", works: true, readOnly: false },
      { name: "DEV/docs", works: true, readOnly: true },
      { name: "DEV/gone", works: false },
    ]);
  },
);
it("ignores a legacy environment dependency policy while keeping host publication independent", async () => {
  const { task, workingDraft, access } = fixture();
  task.environment = {
    id: randomUUID(),
    name: "Older",
    version: 1,
    profile: "auto",
    repositories: [{ tla: "DEV", repo: "checkout" }],
    dependencyAccess: "offline",
  };
  const workspace = await managedWorkspaces({
    workingDraft,
    repositories: () => access,
    shell: true,
    publishes: () => false,
  }).open(task, { receipts: [] }, new AbortController().signal);
  expect(workspace.tools.execution.enabled).toBe(true);
  expect(workspace.tools.drafts.editable).toBe(true);
  expect(workspace.tools.drafts.publishable).toBe(false);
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
