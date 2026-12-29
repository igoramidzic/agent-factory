import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  content,
  draftDiff,
  initialState,
  managedWorkspaces,
  overlay,
  parseState,
  propose,
  type ExecutionRequest,
  type Repo,
  type Task,
  type WorkspaceRepositories,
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
    const { sha } = command.revision;
    expect(await workspace.executionHead(command)).toEqual({ slug: repo.slug, headSha: sha });
    expect(await workspace.draftHead(repo.id)).toMatchObject({ headSha: sha });
  },
);
describe("a chat with several repositories", () => {
  function several() {
    const { task, workingDraft, access, base, command, snapshot, repo } = fixture();
    const at = { ...base, sha: "b".repeat(40) };
    const others = ["ui", "app", "gone"].map((name) => ({
      ...repo,
      id: randomUUID(),
      tlaKey: "OPS",
      name,
      slug: "ops/" + name,
    }));
    task.options.contextRepos = others.map(({ id, name, slug }) => ({
      id,
      tlaId: task.tlaId!,
      tla: "OPS",
      repo: name,
      slug,
      revision: at,
    }));
    const [ui, app] = others;
    const start = content(at, randomUUID(), []);
    const none = { recovery: false, attempt: false, diff: async () => [] };
    const held = {
      others: [
        { ...none, repo: ui!, draft: start, start },
        { ...none, repo: { ...app!, readOnly: true }, recovery: true },
      ],
    };
    const scopes: Parameters<WorkspaceRepositories>[0][] = [];
    const open = async (shell = true) =>
      managedWorkspaces({
        workingDraft: async () => ({ ...(await workingDraft()), ...held }),
        repositories: (scope) => {
          scopes.push(scope);
          const revision = { ...base, sha: parseState(scope.state).baseSha ?? base.sha };
          return {
            ...access,
            open: async () => ({ ...snapshot, revision }),
            resolve: async () => revision,
          };
        },
        shell,
        publishes: () => true,
      }).open(task, { receipts: [] }, new AbortController().signal);
    return { open, scopes, command, repo, ui: ui!, app: app!, start, at };
  }

  it("opens all of them alike, each at its own commit and with what the chat may do there", async () => {
    const { open, scopes, repo } = several();
    const { tools, edited } = await open();
    // By their folders, whichever the chat is recorded in.
    expect(tools.places).toMatchObject(
      [
        { name: "DEV/checkout", folder: "checkout", drafts: { editable: true, recovery: false } },
        {
          name: "OPS/app",
          folder: "app",
          drafts: { editable: false, readOnly: true, recovery: true },
        },
        { name: "OPS/gone", folder: "gone", drafts: { editable: false, publishable: false } },
        // It holds nothing but what the main chat gave it.
        { name: "OPS/ui", folder: "ui", drafts: { editable: true, publishable: false } },
      ].sort((a, b) => (a.folder < b.folder ? -1 : 1)),
    );
    expect(tools.places!.find(({ id }) => id === repo.id)!.repository).toBe(tools.repository);
    expect(scopes.map(({ state }) => parseState(state).baseSha)).toEqual([
      "a".repeat(40),
      ...Array<string>(3).fill("b".repeat(40)),
    ]);
    expect([...edited.keys()]).toEqual([repo.id]);
  });

  it("checks the drafts of every repository before a command, and of one before an edit", async () => {
    const { open, command, repo, ui, app, start, at } = several();
    const workspace = await open();
    for (const { repository } of workspace.tools.places!) await repository.open();
    const repositories = [
      {
        id: repo.id,
        folder: "checkout",
        draft: { id: command.draftRevision!, digest: command.digest! },
      },
      { id: ui.id, folder: "ui", draft: { id: start.id, digest: start.digest } },
      { id: app.id, folder: "app" },
    ];
    const inUi: ExecutionRequest = {
      ...command,
      revision: at,
      draftRevision: start.id,
      digest: start.digest,
      place: { repository: ui.id, folder: "ui", repositories },
    };
    expect(await workspace.executionHead(inUi)).toEqual({
      slug: "ops/ui",
      headSha: at.sha,
    });
    const [first, second, third] = repositories;
    for (const changed of [
      [first!, { id: ui.id, folder: "ui" }, third!],
      [{ ...first!, draft: { ...first!.draft!, id: randomUUID() } }, second!, third!],
      [first!, second!, { id: randomUUID(), folder: "other" }],
    ])
      await expect(
        workspace.executionHead({ ...inUi, place: { ...inUi.place!, repositories: changed } }),
      ).rejects.toThrow();
    // An interrupted edit keeps others out of that repository alone.
    const edit = {
      edits: [{ action: "delete" as const, path: "a", old_text: null, new_text: null }],
    };
    const inApp = { ...inUi, edit, proposal: start, draftRevision: undefined, digest: undefined };
    await expect(
      workspace.executionHead({ ...inApp, place: { repository: app.id, folder: "app" } }),
    ).rejects.toThrow();
    await workspace.executionHead({
      ...inUi,
      edit,
      proposal: start,
      place: { repository: ui.id, folder: "ui" },
    });
    // The turn changed nothing there, so there is nothing to keep.
    await expect(workspace.draftHead(ui.id)).rejects.toThrow();
    expect(await workspace.draftHead(repo.id)).toMatchObject({ headSha: command.revision.sha });
  });
});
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
  ).toMatchObject({ headSha: base.sha });
});

it("binds reads, diff, edits and checks to the same chat, revision and overlay", async () => {
  const { open, task, command, draft, access, base, repo } = fixture();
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
  const head = { slug: repo.slug, headSha: base.sha };
  expect(await workspace.executionHead({ ...command, edit, proposal })).toEqual(head);
  expect(await workspace.executionHead(command)).toEqual(head);
  expect(await workspace.draftHead(repo.id)).toMatchObject({ headSha: base.sha });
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
  const { open, access, snapshot, workingDraft, cancel, command, base, repo } = fixture();
  const active = await workingDraft();
  workingDraft.mockResolvedValue({ ...active, recovery: true });
  const workspace = await open();
  access.open.mockResolvedValueOnce({ ...snapshot, revision: { ...base, sha: "f".repeat(40) } });
  await expect(workspace.tools.repository!.open()).rejects.toThrow();
  await workspace.tools.repository!.open();
  expect(workspace.tools.drafts.editable).toBe(false);
  await expect(async () => workspace.draftHead(repo.id)).rejects.toThrow();
  cancel.abort();
  await expect(async () => workspace.executionHead(command)).rejects.toThrow();
  expect(access.resolve).not.toHaveBeenCalled();
});
