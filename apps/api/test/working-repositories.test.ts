import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createScmRegistry } from "@af/adapters";
import { createClient, listAllEvents } from "@af/client/browser";
import {
  content,
  loadEnv,
  parseState,
  publishDraft,
  type ExecutionClaim,
  type ExecutionResult,
  type SavedDrafts,
} from "@af/core";
import {
  commitToFixture,
  createGitFixture,
  ScriptedModel,
  type ScriptedTurn,
} from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

const newId = () => crypto.randomUUID();
const cited = (repo: string) => ({ path: "index.ts", folder: repo, repository: "DEV/" + repo });
const app = { tla: "DEV", repo: "app" };
const lib = { tla: "DEV", repo: "lib" };
const docs = { tla: "DEV", repo: "docs" };
/** Such as `edit("app = 1", "app = 2")`, in the folder of that repository. */
const edit = (from: string, to: string): ScriptedTurn => [
  {
    tool: "edit_files",
    input: {
      edits: [
        {
          action: "replace",
          path: from.split(" ")[0]! + "/index.ts",
          old_text: from,
          new_text: to,
        },
      ],
    },
  },
];
const command = (command: string, cwd: string): ScriptedTurn => [
  { tool: "run_command", input: { command, cwd, timeoutSeconds: 10 } },
];
const check = command("npm test", "app");
const line = { path: "app/index.ts", startLine: 1, endLine: 1 };

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A chat with `app`, `lib` and `docs`, which its requester cannot push to. It starts in `app`. */
async function setup() {
  const db = await createTestDatabase();
  cleanup.push(() => db.cleanup());
  const { store, pool } = db;
  const fixtures = {
    app: await createGitFixture({ "index.ts": "export const app = 1;\n" }),
    lib: await createGitFixture({ "index.ts": "export const lib = 1;\n" }),
    docs: await createGitFixture({ "index.ts": "export const docs = 1;\n" }),
  };
  for (const fixture of Object.values(fixtures)) cleanup.push(() => fixture.cleanup());
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "git" },
      users: [{ name: "owner", email: "owner@example.com", admin: false, scm: {} }],
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          description: "",
          members: ["owner@example.com"],
          submission: "members",
          repos: Object.entries(fixtures).map(([name, fixture]) => ({
            name,
            slug: fixture.path,
            aliases: [],
            description: "",
            readOnly: name === "docs",
          })),
        },
      ],
    },
    { scmProvider: "git" },
  );
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_GITLAB_ENABLED: "false",
    AF_GITHUB_ENABLED: "false",
  });
  const repositories = conversationRepositories(store, env);
  const server = await buildApp({
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: ["git"] },
    privateRepositories: repositories,
    gitlabEnabled: false,
  });
  cleanup.push(() => server.close());
  const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
  const token = generateToken();
  const user = (await store.findUserByEmail("owner@example.com"))!;
  await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "owner" });
  const owner = createClient({ token, baseUrl });

  /** What the model does next, whatever it is asked. The edit check passes on the way. */
  const script: ScriptedTurn[] = [];
  const models = new ScriptedModel((_, request) => {
    const held = JSON.stringify(request.messages).includes("Not yet");
    if (request.system.startsWith("Classify user intent"))
      return [
        [
          {
            text: !request.system.includes("Return exactly PUBLISH")
              ? "EDIT"
              : held
                ? "DENY"
                : "PUBLISH",
          },
        ],
        ...script.splice(0),
      ];
    if (!request.tools.length) return [[{ text: "DENY" }]];
    // An edit is checked first, which starts the rest of the script over.
    const first = script.findIndex((turn) => "tool" in turn[0]! && turn[0].tool === "edit_files");
    return first < 0 || edited ? script.splice(0) : ((edited = true), script.splice(0, first + 1));
  });
  let edited = false;
  const warn = vi.fn();
  const start = () => startConversations(store, models, env, warn, { repositories });
  let stop = await start();
  cleanup.push(() => stop());
  /** As another process would find the chat: what the model had in mind is gone. */
  const restart = async () => {
    await stop();
    stop = await start();
  };

  const { id } = await owner.createConversation({
    requestId: newId(),
    prompt: "Look around",
    ...app,
    contextRepos: [lib, docs],
    turn: { intent: "ask" },
  });
  const settled = (status = "completed") =>
    vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe(status), {
      timeout: 8000,
    });
  await settled();

  const say = async (text: string, ...turns: ScriptedTurn[]) => {
    edited = false;
    script.splice(0, script.length, ...turns);
    await owner.sendMessage(id, {
      requestId: newId(),
      text,
      turn: { intent: "edit" },
      scopeVersion: (await owner.getTask(id)).chat?.scopeVersion ?? 0,
    });
  };
  /** Stands in for the box: runs the next edit or command that waits. */
  const run = async (
    meanwhile?: () => Promise<unknown>,
    failure?: ExecutionResult["failure"],
    left?: (claim: ExecutionClaim) => SavedDrafts,
  ): Promise<ExecutionClaim> => {
    const worker = newId();
    const work = await vi.waitFor(
      async () => {
        const claim = (await store.claimWork(worker, 30000, { max: 1, perUser: 1 }))?.execution;
        if (!claim) throw Error("Nothing waits");
        return claim;
      },
      { timeout: 8000 },
    );
    await meanwhile?.();
    const actualSha = work.revision.sha;
    const drafts = left?.(work);
    for (const update of [
      { phase: "checkout" } as const,
      { phase: "setup" } as const,
      { phase: "running", actualSha } as const,
      {
        phase: "finish",
        captured: failure ? undefined : work.proposal?.digest,
        drafts,
        result: {
          ...(drafts && { changes: { saved: drafts.length, unsaved: [] } }),
          ...(failure && { failure }),
          durationMs: 1,
          exitCode: failure ? null : 0,
          truncated: false,
          warm: false,
          actualSha,
          timing: {},
          stdout: "",
          stderr: "",
        },
      } as const,
    ])
      expect(await store.executionUpdate(id, worker, work.lease, update)).toBe("ok");
    return work;
  };
  /** Stands in for the box again: goes on with a push until it has ended. */
  const publish = async (meanwhile?: () => Promise<unknown>) => {
    const host = createScmRegistry(env).get("git");
    let publication;
    do {
      const worker = newId();
      const claim = await vi.waitFor(
        async () => {
          const found = (await store.claimWork(worker, 30000, { max: 1, perUser: 1 }))?.publication;
          if (!found) throw Error("Nothing waits");
          return found;
        },
        { timeout: 8000 },
      );
      await meanwhile?.();
      meanwhile = undefined;
      await publishDraft(
        {
          authorize: async () => host,
          update: (change) => store.publicationUpdate(id, worker, claim.lease, change),
        },
        claim,
        new AbortController().signal,
      );
      publication = (await owner.taskChanges(id)).draft!.publication!;
    } while (publication.phase === "queued");
    return publication;
  };
  return {
    db,
    store,
    pool,
    owner,
    id,
    user,
    models,
    fixtures,
    settled,
    say,
    run,
    warn,
    restart,
    publish,
    script,
    stop: () => stop(),
  };
}

// Each edit and push runs real git several times, which takes long on a busy machine.
describe.skipIf(!hasTestDatabase)("a chat with several repositories", { timeout: 20000 }, () => {
  it("edits each of them in one turn and keeps a draft for each", async () => {
    const { owner, id, models, fixtures, settled, say, run, store, warn } = await setup();
    await say(
      "Raise the number everywhere",
      edit("app = 1", "app = 2"),
      check,
      edit("lib = 1", "lib = 2"),
      command("npm run compare", "."),
      [
        { tool: "read_file", input: { ...line, path: "lib/index.ts" } },
        { tool: "read_file", input: line },
      ],
      [{ text: "Raised both.\nAF_SOURCES: lib/index.ts:1 app/index.ts:1" }],
    );
    const first = await run();
    expect(first.repo.name).toBe("app");
    const tested = await run();
    expect(tested.draft?.id).toBe(first.proposal!.id);
    expect(tested.operation.cwd).toBe("app");
    const second = await run();
    expect(second.repo.name).toBe("lib");
    expect(second.revision.sha).toBe(fixtures.lib.head);
    // Every command has all of them side by side, each with what the turn made of it so far.
    const both = await run();
    expect(
      both.checkouts?.map(({ folder, repo, revision, draft }) => ({
        folder,
        repo: repo.name,
        sha: revision.sha,
        draft: draft?.id,
      })),
    ).toEqual([
      { folder: "app", repo: "app", sha: fixtures.app.head, draft: first.proposal!.id },
      { folder: "docs", repo: "docs", sha: fixtures.docs.head },
      { folder: "lib", repo: "lib", sha: fixtures.lib.head, draft: second.proposal!.id },
    ]);
    expect(tested.checkouts?.map(({ draft }) => draft?.id)).toEqual([
      first.proposal!.id,
      undefined,
      undefined,
    ]);
    await settled();
    expect(warn).not.toHaveBeenCalled();

    // It holds the same repositories as before, in the same order.
    const task = await owner.getTask(id);
    expect(task.repo).toBe("app");
    expect(task.chat?.repositories).toMatchObject([app, lib, docs]);
    expect(task.chat?.scopeVersion).toBe(0);

    const inLib = await owner.taskChanges(id, lib);
    const inApp = await owner.taskChanges(id);
    expect(inLib.files[0]?.diff).toContain("+export const lib = 2;");
    expect(inApp.files[0]?.diff).toContain("+export const app = 2;");
    expect(inLib.draft).toMatchObject({ partial: null, headSha: fixtures.lib.head });
    expect(inApp.draft).toMatchObject({
      partial: null,
      headSha: fixtures.app.head,
      checks: [
        { current: true, operation: { command: "npm run compare" } },
        { current: true, operation: { command: "npm test" } },
      ],
    });
    // What ran in one repository is no evidence for another. What ran above them is for each.
    expect(inLib.draft?.checks).toMatchObject([
      { current: true, operation: { command: "npm run compare" } },
    ]);
    expect(inLib.repositories).toMatchObject([
      { ...app, working: true, files: 1, additions: 1, deletions: 1 },
      { ...lib, working: false, files: 1, additions: 1, deletions: 1 },
      { ...docs, working: false, files: 0 },
    ]);
    expect(inApp.repositories).toEqual(inLib.repositories);
    await expect(owner.taskChanges(id, { tla: "DEV", repo: "other" })).rejects.toMatchObject({
      status: 404,
    });

    // The model kept its own messages.
    const last = JSON.stringify(models.requests.at(-1)!.messages);
    expect(last).toContain("Raise the number everywhere");
    expect(last).toContain("export const app = 2;");

    // Lines are cited as drafts of the repository they are in.
    const answer = (await listAllEvents(owner, id)).findLast((e) => e.type === "task.completed")!;
    expect(answer.payload.citations).toMatchObject([
      { ...cited("lib"), draftRevision: inLib.draft!.current!.id },
      { ...cited("app"), draftRevision: inApp.draft!.current!.id },
    ]);
    expect((await owner.taskSource(id, answer.seq, 0)).lines[0]).toContain("lib = 2");
    expect((await owner.taskSource(id, answer.seq, 1)).lines[0]).toContain("app = 2");

    // The next turn adds to one without losing the other.
    await say("Once more", edit("app = 2", "app = 3"), [{ text: "Done." }]);
    expect((await run()).proposal?.files[0]?.before).toContain("app = 1");
    await settled();
    expect((await owner.taskChanges(id)).files[0]?.diff).toContain("+export const app = 3;");
    expect((await owner.taskChanges(id, lib)).files[0]?.diff).toContain("+export const lib = 2;");
    expect((await owner.taskSource(id, answer.seq, 0)).lines[0]).toContain("lib = 2");
    expect((await store.getTask(id))?.options.contextRepos?.[0]?.revision.sha).toBe(
      fixtures.lib.head,
    );
  });

  it("goes on from the store after a restart, and tells apart what ran where", async () => {
    const { owner, id, models, settled, say, run, restart } = await setup();
    await say("Raise both", edit("app = 1", "app = 2"), edit("lib = 1", "lib = 2"), [
      { text: "Done." },
    ]);
    await run();
    await run(restart);
    await settled();
    // Each edit is told again as the model asked for it.
    const last = JSON.stringify(models.requests.at(-1)!.messages);
    for (const path of ["app/index.ts", "lib/index.ts"]) expect(last).toContain(`"${path}"`);
    // And it is told what changed in each repository.
    for (const name of ["app", "lib"])
      expect(last.replaceAll("\\", "")).toMatch(
        new RegExp(`"DEV/${name}","revision":\\{[^}]*\\},"draft":\\["index\\.ts"\\]`),
      );
    expect((await owner.taskChanges(id)).repositories).toMatchObject([
      { ...app, files: 1 },
      { ...lib, files: 1 },
      docs,
    ]);
  });

  it("saves what one command changed in each of them, as far as nothing is in its way", async () => {
    const { owner, id, models, store, settled, say, run, stop, restart } = await setup();
    const write =
      (to: number, ...names: string[]) =>
      ({ checkouts }: ExecutionClaim): SavedDrafts =>
        checkouts!
          .filter(({ folder }) => names.includes(folder))
          .map(({ folder, repo, revision }) => ({
            repository: repo.id,
            draft: content(revision, newId(), [
              {
                path: "index.ts",
                before: `export const ${folder} = 1;\n`,
                after: `export const ${folder} = ${to};\n`,
                mode: "100644",
              },
            ]),
          }));
    await say("Raise both", command("./raise.sh", "."), check, [{ text: "Raised." }]);
    const { checkouts } = await run(undefined, undefined, write(2, "app", "lib"));
    expect(checkouts?.some(({ draft }) => draft)).toBe(false);
    // The next command starts from what the first one left.
    expect((await run()).checkouts?.map(({ draft }) => draft?.files[0]?.after)).toEqual([
      "export const app = 2;\n",
      undefined,
      "export const lib = 2;\n",
    ]);
    await settled();
    for (const at of [app, lib]) {
      const { files, draft } = await owner.taskChanges(id, at);
      expect(files[0]?.diff).toContain(`+export const ${at.repo} = 2;`);
      expect(draft).toMatchObject({ partial: null });
    }

    // A turn that breaks off leaves its edits to be resumed or dropped, in the one it changed.
    await say("Raise the library", edit("lib = 2", "lib = 3"), [{ text: "Unread." }]);
    await run(() => stop());
    await owner.cancel(id);
    await settled("cancelled");
    await restart();
    const partial = (await owner.taskChanges(id, lib)).draft!.partial!;
    expect(partial.files[0]?.diff).toContain("+export const lib = 3;");
    expect((await owner.taskChanges(id)).draft?.partial).toBeNull();

    // The others go on, and what a command writes there does not replace them.
    await say("Raise both", command("./raise.sh", "."), [{ text: "The library waits." }]);
    await run(undefined, undefined, write(4, "app", "lib"));
    await settled();
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain("interruptedEdit");
    expect((await owner.taskChanges(id)).files[0]?.diff).toContain("+export const app = 4;");
    const kept = await owner.taskChanges(id, lib);
    expect(kept.files[0]?.diff).toContain("+export const lib = 2;");
    expect(kept.draft?.partial?.revision.id).toBe(partial.revision.id);
    const { turn } = parseState((await store.getTask(id))!.state);
    const { receipts } = await store.executionContext(id, turn);
    expect(receipts.at(-1)?.result.changes).toMatchObject({ incomplete: true });
    await owner.draftAction(
      id,
      {
        action: "drop",
        requestId: newId(),
        expectedRevision: kept.draft!.current!.id,
        expectedPartial: partial.revision.id,
      },
      lib,
    );
    expect((await owner.taskChanges(id, lib)).draft?.partial).toBeNull();
  });

  it("acts on a draft and publishes it, whichever of them it is in", async () => {
    const { owner, id, settled, say, run, store } = await setup();
    await say("Raise both", edit("app = 1", "app = 2"), edit("lib = 1", "lib = 2"), [
      { text: "Done." },
    ]);
    await run();
    await run();
    await settled();
    const saved = (await owner.taskChanges(id, lib)).draft!.current!;
    const act = (action: "discard" | "undo", expectedRevision: string) =>
      owner.draftAction(
        id,
        { action, requestId: newId(), expectedRevision, expectedPartial: null },
        lib,
      );
    const discarded = await act("discard", saved.id);
    expect(discarded.files).toEqual([]);
    expect((await owner.taskChanges(id)).files).toHaveLength(1);
    const undone = await act("undo", discarded.draft!.current!.id);
    expect(undone.files[0]?.diff).toContain("+export const lib = 2;");
    expect((await owner.getTask(id)).repo).toBe("app");

    const revision = undone.draft!.current!.id;
    const prepared = await owner.publication(
      id,
      {
        action: "prepare",
        requestId: newId(),
        revision,
        branch: "agent-factory/lib",
        message: "Raise the number",
      },
      lib,
    );
    expect(prepared.draft?.publication).toMatchObject({ phase: "preparing", revision });
    expect((await owner.getTask(id)).repo).toBe("lib");
    // The other repository has no publication of its own.
    expect((await owner.taskChanges(id, app)).draft?.publication).toBeUndefined();
    const { publication } = (await store.claimWork("box", 30000, { max: 1, perUser: 1 }))!;
    expect(publication).toMatchObject({ repo: { name: "lib" }, draft: { id: revision } });
    const other = (await owner.taskChanges(id, app)).draft!.current!.id;
    const ask = {
      requestId: newId(),
      text: "Push the current changes to a new branch.",
      turn: { intent: "edit" as const, publicationRevision: other },
    };
    // One at a time: a publication in progress holds the chat where it is.
    await expect(owner.sendMessage(id, ask)).rejects.toMatchObject({ status: 409 });
    await owner.publication(id, {
      action: "stop",
      id: prepared.draft!.publication!.id,
      requestId: newId(),
    });
    await owner.sendMessage(id, ask);
    expect((await owner.getTask(id)).repo).toBe("app");
  });

  const push = (repository = "app"): ScriptedTurn => [
    {
      tool: "offer_publication",
      input: {
        repository,
        message: "Raise the number",
        title: "Raise the number",
        body: "Raises it.",
      },
    },
  ];
  const answers = async (owner: Awaited<ReturnType<typeof setup>>["owner"], id: string) =>
    (await listAllEvents(owner, id)).filter((e) => e.type === "task.completed");

  it("pushes what it edited and goes on with the same answer", async () => {
    const { owner, id, models, fixtures, settled, say, run, publish, warn } = await setup();
    await say(
      "Raise the number and push it",
      [{ tool: "read_file", input: line }],
      edit("app = 1", "app = 2"),
      push(),
      edit("app = 2", "app = 3"),
      [{ text: "Pushed 2, and raised it to 3 since.\nAF_SOURCES: app/index.ts:1" }],
    );
    await run();
    const pushed = await publish();
    expect(pushed).toMatchObject({ phase: "published", confirmed: true, answer: "answer-2" });
    const work = await run();
    // The checkout goes on from the pushed commit.
    expect(work.revision).toMatchObject({ sha: pushed.commit, ref: pushed.branch });
    expect(work.proposal?.files[0]).toMatchObject({ before: "export const app = 2;\n" });
    await settled();
    expect(warn).not.toHaveBeenCalled();
    expect(fixtures.app.head).not.toBe(pushed.commit);

    const [, answer] = await answers(owner, id);
    expect(answer!.payload).toMatchObject({
      turn: 2,
      summary: "Pushed 2, and raised it to 3 since.",
    });
    const changes = await owner.taskChanges(id);
    expect(changes.files[0]?.diff).toContain("+export const app = 3;");
    expect(changes.draft?.allChanges?.[0]?.diff).toContain("-export const app = 1;");
    // The model kept its messages, and the lines it read before the push can still be opened.
    const last = JSON.stringify(models.requests.at(-1)!.messages);
    expect(last).toContain("Raise the number and push it");
    expect(last).toContain(`Pushed to the branch ${pushed.branch}, as commit`);
    expect(last).toContain("read_file");
    expect(last).not.toContain("Revision changed");
    expect(answer!.payload.citations).toMatchObject([{ path: "index.ts", sha: pushed.commit }]);
  });

  it("pushes each of them when one message asks for all", async () => {
    const { owner, id, models, fixtures, settled, say, run, publish, restart, warn } =
      await setup();
    await say(
      "Raise both and push them",
      edit("app = 1", "app = 2"),
      edit("lib = 1", "lib = 2"),
      push("lib"),
      push(),
      [{ text: "Pushed both." }],
    );
    await run();
    await run();
    const second = await publish();
    const first = await publish(restart);
    await settled();
    expect(warn).not.toHaveBeenCalled();
    expect([first, second]).toMatchObject([
      { phase: "published", repository: realpathSync(fixtures.app.path) },
      { phase: "published", repository: realpathSync(fixtures.lib.path) },
    ]);
    const { messages } = models.requests.at(-1)!;
    expect(JSON.stringify(messages)).toContain(`Pushed to the branch ${first.branch}`);
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("Pushed both.");
    for (const [at, { branch }] of [
      [app, first],
      [lib, second],
    ] as const) {
      const { draft, files } = await owner.taskChanges(id, at);
      expect(files).toEqual([]);
      expect(draft).toMatchObject({ partial: null, published: { branch, answer: "answer-2" } });
    }
  });

  it("offers the draft of another repository than the one the chat started in", async () => {
    const { owner, id, settled, say, run } = await setup();
    await say("Not yet, but raise the library", edit("lib = 1", "lib = 2"), push("lib"), [
      { text: "Raised." },
    ]);
    await run();
    await settled();
    const { current } = (await owner.taskChanges(id, lib)).draft!;
    expect((await answers(owner, id)).at(-1)!.payload.publicationOffer).toMatchObject({
      revision: current!.id,
    });
  });

  it("knows after a restart that it pushed", async () => {
    const { owner, id, models, settled, say, run, publish, restart } = await setup();
    await say("Raise the number and push it", edit("app = 1", "app = 2"), check, push(), [
      { text: "Pushed." },
    ]);
    await run();
    await run();
    const { branch } = await publish(restart);
    await settled();
    const { messages } = models.requests.at(-1)!;
    const told = JSON.stringify(messages);
    expect(told).toContain("Raise the number and push it");
    // The calls and their results are rebuilt in the order they were made.
    const order = [
      "edit_files",
      "npm test",
      '"offer_publication"',
      "Pushed to the branch " + branch,
    ];
    const at = order.map((text) => told.indexOf(text));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("Pushed.");
  });

  it("reads a message that comes while it pushes, and pushes nothing the message may stop", async () => {
    const { owner, id, models, settled, say, run, publish, store, script } = await setup();
    await say("Raise the number and push it", edit("app = 1", "app = 2"), push());
    await run();
    const send = (text: string, queue?: true) =>
      owner.sendMessage(id, { requestId: newId(), text, ...(queue && { queue }) });
    await publish(async () => {
      script.push([{ text: "Pushed, and yes." }]);
      await send("Is it tested?");
      await send("Then the docs", true);
      // What needs a turn of its own still waits for the push.
      await expect(
        owner.sendMessage(id, { requestId: newId(), text: "Why?", turn: { intent: "ask" } }),
      ).rejects.toMatchObject({ status: 409 });
    });
    await vi.waitFor(async () => expect(await answers(owner, id)).toHaveLength(3), {
      timeout: 8000,
    });
    await settled();
    const [, answer] = await answers(owner, id);
    expect(answer!.payload.summary).toBe("Pushed, and yes.");
    expect(JSON.stringify(models.requests.map((r) => r.messages))).toContain("Is it tested?");

    // One that comes before the push has started is read first.
    const publishWork = vi.spyOn(store, "publishWork");
    publishWork.mockImplementationOnce(async (...args) => {
      script.push([{ text: "Waiting." }]);
      await send("Wait");
      return store.publishWork(...args);
    });
    const { publication } = (await owner.taskChanges(id)).draft!;
    await say("Raise it again and push", edit("app = 2", "app = 3"), push());
    await run();
    await settled();
    expect(await publishWork.mock.results[0]!.value).toBe("newer");
    expect((await owner.taskChanges(id)).draft!.publication?.id).toBe(publication!.id);
    const told = JSON.stringify(models.requests.at(-1)!.messages);
    expect(told).toContain("Nothing was pushed yet: the user wrote something more");
    expect(told).toContain("Wait");
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("Waiting.");
  });

  it("still knows after a command that the button was taken back", async () => {
    const { owner, id, models, settled, say, run, store, script } = await setup();
    await say("Raise the number", edit("app = 1", "app = 2"), [{ text: "Raised." }]);
    await run();
    await settled();
    const { current } = (await owner.taskChanges(id)).draft!;
    const asked = models.requests.length;
    const list = store.listMessages.bind(store);
    let held = false;
    vi.spyOn(store, "listMessages").mockImplementation(async (...args) => {
      // The agent reads it with its next step, which runs a command before it wants to push.
      if (!held && models.requests.length > asked) {
        held = true;
        script.push(check, push(), [{ text: "Not pushed." }]);
        await owner.sendMessage(id, { requestId: newId(), text: "Not yet, wait" });
      }
      return list(...args);
    });
    script.push([{ tool: "read_file", input: line }]);
    await owner.sendMessage(id, {
      requestId: newId(),
      text: "Commit these changes with a clear message and push them.",
      turn: { intent: "edit", publicationRevision: current!.id },
    });
    await run();
    await settled();
    expect(held).toBe(true);
    expect((await owner.taskChanges(id)).draft?.publication).toBeUndefined();
    const { payload } = (await answers(owner, id)).at(-1)!;
    expect(payload.summary).toBe("Not pushed.");
    expect(payload.publicationOffer).toMatchObject({ revision: current!.id });
  });

  it("does not go round in circles over a message that it cannot read in this turn", async () => {
    const { owner, id, models, settled, say, run, store } = await setup();
    const publishWork = vi.spyOn(store, "publishWork").mockResolvedValue("newer");
    await say("Raise the number and push it", edit("app = 1", "app = 2"), push(), push(), push(), [
      { text: "Not pushed." },
    ]);
    await run();
    await settled();
    expect(publishWork).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toMatch(
      /wrote something more\. Read that first.*Nothing was pushed\. The user wrote/,
    );
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("Not pushed.");
  });

  it("stops the turn with its push", async () => {
    const { owner, id, settled, say, run, store, models } = await setup();
    await say("Raise the number and push it", edit("app = 1", "app = 2"), push(), [
      { text: "Never said." },
    ]);
    await run();
    await vi.waitFor(async () =>
      expect((await owner.taskChanges(id)).draft?.publication?.phase).toBe("preparing"),
    );
    const asked = models.requests.length;
    expect((await owner.cancel(id)).status).toBe("cancelled");
    expect((await owner.taskChanges(id)).draft?.publication?.phase).toBe("stopped");
    expect(await store.claimWork("box", 30000, { max: 1, perUser: 1 })).toBeNull();
    expect(models.requests).toHaveLength(asked);
    expect(await answers(owner, id)).toHaveLength(1);
    // The work is still there, and the next turn is an ordinary one.
    expect((await owner.taskChanges(id)).files[0]?.diff).toContain("+export const app = 2;");
    await say("What is left?", [{ text: "The push." }]);
    await settled();
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("The push.");
  });

  it("says so when a push did not go through", async () => {
    const { owner, id, models, fixtures, settled, say, run, publish, store } = await setup();
    await say("Raise the number and push it", edit("app = 1", "app = 2"), push(), [
      { text: "It was not pushed." },
    ]);
    await run();
    const rename = async (from: string, to: string) =>
      execFileSync("git", ["branch", "-m", from, to], { cwd: fixtures.app.path });
    // The branch that a request would go to is gone.
    await publish(() => rename("main", "away"));
    await settled();
    await rename("away", "main");
    expect((await owner.taskChanges(id)).draft?.publication?.phase).toBe("blocked");
    const told = JSON.stringify(models.requests.at(-1)!.messages);
    expect(told).toContain("Nothing was pushed. The branch or linked request changed");
    const events = await listAllEvents(owner, id);
    expect(events.findLast((e) => e.payload.tool === "offer_publication")!.payload).toMatchObject({
      phase: "finished",
      summary: "push",
      isError: true,
      error: expect.stringContaining("Check both heads") as string,
    });
    expect((await answers(owner, id)).at(-1)!.payload.summary).toBe("It was not pushed.");

    // A push that the service refuses to start does not end the turn either, and is not repeated.
    const refuse = vi.spyOn(store, "publishWork").mockResolvedValue({ refused: "Not now" });
    await say("Push it again", push(), push(), [{ text: "Not possible now." }]);
    await settled();
    expect(refuse).toHaveBeenCalledOnce();
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toMatch(
      /Nothing was pushed\. Not now\..*cannot start in this turn/,
    );
  });

  it("saves none of a turn's edits when one of them failed, whatever the agent says", async () => {
    const { owner, id, warn, settled, say, run } = await setup();
    await say("Raise it twice", edit("app = 1", "app = 2"), edit("app = 2", "app = 3"), [
      { text: "Done." },
    ]);
    await run();
    await run(undefined, "edit");
    await settled("failed");
    expect(warn.mock.calls).toEqual([[{ taskId: id, reason: "incomplete_edit" }]]);
    // The requester decides what becomes of the part that worked.
    const { files, draft } = await owner.taskChanges(id);
    expect(files).toEqual([]);
    expect(draft).toMatchObject({ current: null });
    expect(draft?.partial?.files[0]?.diff).toContain("+export const app = 2;");
  });

  it("stays at the commit it cited when an older version of the app kept no other pin", async () => {
    const { db, store, owner, id, fixtures, settled } = await setup();
    const pin = async () => parseState((await store.getTask(id))!.state);
    const state = await pin();
    const { baseSha, baseBranch } = state;
    expect({ baseSha, baseBranch }).toEqual({ baseSha: fixtures.app.head, baseBranch: "main" });
    await db.setTask(id, { state: { ...state, baseSha: null, baseBranch: null } });
    await commitToFixture(fixtures.app, { "index.ts": "export const app = 9;\n" });
    await owner.sendMessage(id, {
      requestId: newId(),
      text: "What is there?",
      turn: { intent: "ask" },
    });
    await settled();
    expect(await pin()).toMatchObject({ baseSha, baseBranch });
  });

  it("changes a repository without push access, and refuses only to publish it", async () => {
    const { owner, id, models, pool, settled, say, run, publish, warn } = await setup();
    await say("Raise the docs", edit("docs = 1", "docs = 2"), command("npm test", "docs"), [
      { text: "Raised. You cannot push there." },
    ]);
    expect((await run()).repo.name).toBe("docs");
    expect(await run()).toMatchObject({ repo: { name: "docs" }, capture: true });
    await settled();
    expect(warn).not.toHaveBeenCalled();
    const { tools, system, messages } = models.requests.at(-1)!;
    expect(tools).toEqual(
      expect.arrayContaining([{ name: "run_command" }, { name: "edit_files" }]),
    );
    // The one thing it is told: nothing there can be pushed, and it is not offered.
    const offer = (await answers(owner, id)).at(-1)!.payload.publicationOffer;
    expect(offer).toBeUndefined();
    expect(system).toContain('Where "push" is "no access", the user cannot push.');
    expect(JSON.stringify(messages)).toContain('\\"push\\":\\"no access\\"');

    const { files, draft } = await owner.taskChanges(id, docs);
    expect(files[0]?.diff).toContain("+export const docs = 2;");
    expect(draft).toMatchObject({ editable: true, readOnly: true });
    expect(draft).not.toHaveProperty("publishable");
    const revision = draft!.current!.id;
    const refused = { status: 409, message: expect.stringContaining("push access") as string };
    await expect(
      owner.sendMessage(id, {
        requestId: newId(),
        text: "Open the pull request.",
        turn: { intent: "edit", publicationRevision: revision },
        scopeVersion: 0,
      }),
    ).rejects.toMatchObject(refused);

    // Once they may push, the same draft goes out.
    await pool.query("UPDATE repos SET read_only=false WHERE name='docs'");
    await owner.publication(
      id,
      {
        action: "prepare",
        requestId: newId(),
        branch: "agent-factory/docs",
        message: "Raise the docs",
        revision,
      },
      docs,
    );
    expect((await publish()).phase).toBe("ready");
  });

  it("goes on and publishes while others push to the branch it started from", async () => {
    const { owner, id, fixtures, settled, say, run, publish, warn } = await setup();
    const { path, head } = fixtures.app;
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=A", "-c", "user.email=a@example.com", ...args], {
        cwd: path,
        encoding: "utf8",
      }).trim();
    let others = 0;
    const push = () => commitToFixture(fixtures.app, { "other.ts": `export {}; // ${++others}\n` });

    // The branch moves while an edit runs, then again while a check does.
    await say("Raise it", edit("app = 1", "app = 2"), check, [{ text: "Raised." }]);
    await run(push);
    await run(push);
    await settled();
    const first = (await owner.taskChanges(id)).draft!;
    expect(first).toMatchObject({ partial: null, base: { sha: head } });
    expect(first.headSha).not.toBe(head);
    expect(first.current).not.toBeNull();

    // It had moved before this turn began.
    await say("Raise it again", edit("app = 2", "app = 3"), [{ text: "Raised again." }]);
    await run(push);
    await settled();
    expect(warn).not.toHaveBeenCalled();
    const { files, draft } = await owner.taskChanges(id);
    expect(files[0]?.diff).toContain("+export const app = 3;");

    // The new branch grows from the commit the chat read, wherever main is by now.
    const branch = "agent-factory/raise";
    const prepare = { action: "prepare" as const, branch, message: "Raise it" };
    await owner.publication(id, {
      ...prepare,
      requestId: newId(),
      revision: draft!.current!.id,
    });
    const ready = await publish(push);
    expect(ready.phase, ready.issue).toBe("ready");
    await owner.publication(id, {
      action: "confirm",
      requestId: newId(),
      id: ready.id,
      approval: ready.approval!,
    });
    const published = await publish(push);
    expect(published.phase, published.issue).toBe("published");
    expect(git("rev-parse", branch + "^")).toBe(head);
    expect(git("diff", "--name-only", head, branch)).toBe("index.ts");

    // From here on the chat adds to that branch, so a commit it has not read is in the way.
    const theirs = git("commit-tree", branch + "^{tree}", "-p", branch, "-m", "Theirs");
    git("update-ref", "refs/heads/" + branch, theirs);
    await say("Once more", edit("app = 3", "app = 4"), [{ text: "Unread." }]);
    await settled();
    expect((await owner.taskChanges(id)).files).toEqual([]);
    const last = (await listAllEvents(owner, id)).findLast((e) => e.type === "task.completed")!;
    expect(last.payload.summary).toContain("has commits that this chat has not read");
    expect(git("rev-parse", branch)).toBe(theirs);
  });

  it("brings a repository back on the commit its draft was made on", async () => {
    const { owner, id, fixtures, store, settled, say, run } = await setup();
    await say("Raise the library", edit("lib = 1", "lib = 2"), [{ text: "Done." }]);
    await run();
    await settled();
    await owner.setChatRepositories(id, { version: 0, repositories: [app] });
    expect((await owner.taskChanges(id)).repositories).toBeUndefined();
    await commitToFixture(fixtures.lib, { "new.ts": "export {};\n" });
    await owner.setChatRepositories(id, { version: 1, repositories: [app, lib] });
    expect((await store.getTask(id))!.options.contextRepos![0]!.revision.sha).toBe(
      fixtures.lib.head,
    );
    expect((await owner.taskChanges(id, lib)).files[0]?.diff).toContain("+export const lib = 2;");
  });

  it("starts each repository on its branch, and switches until the chat has work there", async () => {
    const { owner, fixtures, id, say, settled, run } = await setup();
    const branchOff = (fixture: { path: string; head: string }, name: string, text: string) => {
      const git = (args: string[], input?: string) =>
        execFileSync("git", args, { cwd: fixture.path, input }).toString().trim();
      const blob = git(["hash-object", "-w", "--stdin"], text);
      const tree = git(["mktree"], `100644 blob ${blob}\tindex.ts\n`);
      const commit = git(["commit-tree", tree, "-p", fixture.head, "-m", name]);
      git(["update-ref", "refs/heads/" + name, commit]);
    };
    branchOff(fixtures.app, "feature/app", "export const app = 10;\n");
    branchOff(fixtures.lib, "feature/lib", "export const lib = 10;\n");

    expect((await owner.catalog()).branches).toBe(true);
    const listed = await owner.repositoryBranches(app);
    expect(listed).toMatchObject({ default: "main", more: false });
    expect(listed.branches[0]).toBe("main");
    expect(listed.branches).toContain("feature/app");
    expect((await owner.repositoryBranches({ ...app, search: "FEAT" })).branches).toEqual([
      "feature/app",
    ]);
    await expect(owner.repositoryBranches({ ...app, repo: "other" })).rejects.toMatchObject({
      status: 403,
    });

    // A new chat reads the branches it names, and the default one elsewhere.
    const body = {
      requestId: newId(),
      prompt: "Look around",
      ...app,
      baseBranch: "feature/app",
      contextRepos: [{ ...lib, baseBranch: "feature/lib" }, docs],
      turn: { intent: "ask" as const },
    };
    const started = await owner.createConversation(body);
    expect(started.chat?.branches).toEqual([
      { name: "feature/app" },
      { name: "feature/lib" },
      { name: null },
    ]);
    expect((await owner.createConversation(body)).id).toBe(started.id);
    await expect(
      owner.createConversation({ ...body, contextRepos: [lib, docs] }),
    ).rejects.toMatchObject({ status: 409 });
    await vi.waitFor(
      async () => {
        const { status, chat } = await owner.getTask(started.id);
        expect(status).toBe("completed");
        expect(chat?.branches?.map(({ name }) => name)).toEqual([
          "feature/app",
          "feature/lib",
          "main",
        ]);
      },
      { timeout: 8000 },
    );

    // One that is under way moves either repository, and says so in its history.
    const branches = async () => (await owner.getTask(id)).chat?.branches;
    expect(await branches()).toEqual([{ name: "main" }, { name: "main" }, { name: "main" }]);
    const to = (baseBranch: string) => ({ ...app, baseBranch });
    await owner.setChatRepositories(id, {
      version: 0,
      repositories: [to("feature/app"), { ...lib, baseBranch: "feature/lib" }, docs],
    });
    expect(await branches()).toEqual([
      { name: "feature/app" },
      { name: "feature/lib" },
      { name: "main" },
    ]);
    const switched = async () =>
      (await listAllEvents(owner, id)).flatMap((e) =>
        e.type === "branch.switched" ? [e.payload] : [],
      );
    expect(await switched()).toEqual([
      { repository: "app", from: "main", to: "feature/app" },
      { repository: "lib", from: "main", to: "feature/lib" },
    ]);
    await expect(
      owner.setChatRepositories(id, { version: 1, repositories: [to("gone"), lib, docs] }),
    ).rejects.toMatchObject({ status: 409 });

    // The edit only fits what the branch has.
    await say("Raise it", edit("app = 10", "app = 11"), [{ text: "Done." }]);
    await run();
    await settled();
    expect((await owner.taskChanges(id)).files[0]?.diff).toContain("+export const app = 11;");
    expect(await branches()).toEqual([
      { name: "feature/app", fixed: true },
      { name: "feature/lib" },
      { name: "main" },
    ]);
    await expect(
      owner.setChatRepositories(id, { version: 1, repositories: [to("main"), lib, docs] }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("already has work in app") as string,
    });
    // The others still can, and naming the branch it is on changes nothing.
    await owner.setChatRepositories(id, {
      version: 1,
      repositories: [to("feature/app"), { ...lib, baseBranch: "main" }, docs],
    });
    expect((await branches())?.map(({ name }) => name)).toEqual(["feature/app", "main", "main"]);
    expect(await switched()).toHaveLength(3);
    expect((await owner.taskChanges(id)).files).toHaveLength(1);
  });
});
