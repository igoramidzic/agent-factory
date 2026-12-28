import { createScmRegistry } from "@af/adapters";
import { createClient, listAllEvents } from "@af/client/browser";
import {
  loadEnv,
  parseState,
  publishDraft,
  replyActionSchema,
  repositoryRequests,
  type ActivityNote,
  type RequestActivity,
} from "@af/core";
import { promptOf, ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { openGitRepository } from "@af/scm-git";
import { recordTraces } from "@af/tracing/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { createGitHubConnect } from "../src/github";
import type { ConversationRepositories } from "../src/repositories";
import { requestHosts, type RequestHost, type RequestHosts } from "../src/request-hosts";
import { startSuggestionWatcher, suggestionPrompt } from "../src/suggestions";
import { publicationFixture } from "./publication-fixture";

const newId = () => crypto.randomUUID();
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const url = "https://github.com/acme/app/pull/42";
const note = (id: string, body: string, mine = false): ActivityNote => ({
  id,
  author: mine ? "one" : "sam",
  mine,
  body,
  at: "2026-12-25T10:00:00Z",
  url: url + "#" + id,
});
const fix = {
  labels: ["checks"],
  action: "fix",
  title: "Fix the failing script test",
  reason: "The test job fails.",
  reply: null,
};
const reply = {
  labels: ["C1"],
  action: "reply",
  title: "Tell Sam why the name stays",
  reason: "Sam proposed another name.",
  reply: "It matches the API.",
};
/** The agent does what it proposed, as it was told to. */
const go: ScriptedTurn = [{ tool: "carry_out", input: { proposal: "P1" } }];
const lastTold = (models: ScriptedModel) => JSON.stringify(models.requests.at(-1)!.messages);
const suggest = (...suggestions: object[]): ScriptedTurn[] => [
  [{ tool: "suggest", input: { suggestions } }],
];

async function setup() {
  const f = await publicationFixture("github");
  cleanup.push(() => f.cleanup());
  const { store, pool, owner, repo, remote, sha } = f;
  const head = remote(
    "-c",
    "user.name=One",
    "-c",
    "user.email=one@example.com",
    "commit-tree",
    sha + "^{tree}",
    "-p",
    sha,
    "-m",
    "Add retries",
  ).trim();
  remote("update-ref", "refs/heads/retries", head);

  const git = createScmRegistry(f.env).get("git").publication(f.path);
  const { repository } = await git.identity();

  // The host, as both the watcher and the chats see it.
  const world = {
    listed: [{ number: 42, fingerprint: "one" }],
    down: false,
    activity: {
      provider: "github",
      number: 42,
      title: "Add retries",
      url,
      state: "open",
      draft: false,
      mine: true,
      sameRepo: true,
      sourceBranch: "retries",
      targetBranch: "main",
      headSha: head,
      headAt: "2026-12-25T09:00:00Z",
      description: "",
      checks: [{ name: "test", status: "failed", optional: false, url: null, log: "9" }],
      threads: [
        {
          id: "7",
          resolved: false,
          path: "script.sh",
          line: 1,
          hunk: null,
          notes: [note("8", "Rename this?")],
        },
      ],
      comments: [],
    } as RequestActivity,
  };
  const send = vi.fn<RequestHost["reply"]>(async () => ({ url: url + "#sent" }));
  const read = vi.fn<RequestHost["read"]>(async () => {
    if (world.down) throw Error("offline");
    return structuredClone(world.activity);
  });
  const hosts: RequestHosts = {
    covers: ({ readOnly }) => !readOnly,
    async open(user, repoId) {
      const found = await store.getAccessibleRepo(user, repoId);
      return (
        found && {
          repo: found,
          provider: "github",
          site: "https://github.com",
          repository,
          own: async () => {
            if (world.down) throw Error("offline");
            return user === owner.id ? world.listed : [];
          },
          read,
          logs: async () => [{ name: "test", lines: ["Error: script exists"] }],
          reply: send,
        }
      );
    },
  };
  const repositories: ConversationRepositories = (task, signal) => {
    const { baseSha, baseBranch } = parseState(task.state);
    const at = async (ref: string) => {
      const { revision, ...snapshot } = await openGitRepository(f.path, ref, signal);
      const named = ref === baseSha && baseBranch ? { ref: baseBranch } : {};
      return { ...snapshot, revision: { ...revision, ...named, provider: "github" as const } };
    };
    return {
      metrics: repositoryRequests(signal).metrics,
      async authorize() {
        if (!(await store.getAccessibleRepo(task.requesterId, repo.id))) throw Error("Denied");
      },
      resolve: async (ref) => (await at(ref)).revision,
      open: () => at(baseSha ?? task.options.baseBranch ?? "main"),
    };
  };

  /** What the triage says next, what the chat's agent does, and whether to push for it. */
  const script = {
    triage: suggest(fix, reply),
    chat: [[{ text: "Done." }]] as ScriptedTurn[],
    push: "DENY",
    /** Whether the person's own message asks for what the agent proposed. */
    go: "GO",
  };
  const models = new ScriptedModel((_, request) => {
    if (request.tools.some((tool) => tool.name === "suggest")) return script.triage;
    if (request.system.includes("Return exactly PUBLISH")) return [[{ text: script.push }]];
    if (request.system.includes("Return exactly GO")) return [[{ text: script.go }]];
    if (request.system.startsWith("Classify user intent")) return [[{ text: "EDIT" }]];
    return request.tools.length ? script.chat : [[{ text: "DENY" }]];
  });
  const triaged = () =>
    models.requests.filter((request) => request.tools.some((tool) => tool.name === "suggest"));
  const warn = vi.fn();
  const watcher = startSuggestionWatcher({
    store,
    hosts,
    model: () => models.languageModel("triage"),
    effort: "low",
    minutes: 5,
    warn,
    tickMs: 60_000,
  });
  cleanup.push(() => watcher.stop());
  const app = await buildApp({
    store,
    // GitHub is only there on one's own machine. Two people still have to be told apart.
    auth: { ...createTokenAuth(store), id: "local" },
    chat: { shell: false, unisolated: false, web: false, autoPublish: true, publishes: ["github"] },
    privateRepositories: repositories,
    storeDraft: store.taskDraft.bind(store),
    citedDraft: store.citedDraft.bind(store),
    submitPublication: store.submitPublication.bind(store),
    github: createGitHubConnect(store),
    requestHosts: hosts,
    suggestions: watcher,
  });
  cleanup.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = async (name: string) => {
    const token = generateToken();
    const user = (await store.findUserByEmail(name + "@example.com"))!;
    await store.createApiToken({ userId: user.id, name, tokenHash: hashToken(token) });
    return createClient({ token, baseUrl });
  };
  const one = await client("one");
  const two = await client("two");
  const stop = await startConversations(store, models, { ...f.env, AF_CHAT_SHELL: false }, warn, {
    repositories,
    hosts,
  });
  cleanup.push(stop);
  const project = await one.saveProject({
    name: "App",
    repositories: [{ tla: "DEV", repo: "demo" }],
    profile: "auto",
  });
  /** Makes the next look due, and waits until it is over. */
  const look = async () => {
    await pool.query("UPDATE repository_watches SET check_at=now()");
    await one.projectSuggestions(project.id);
    return vi.waitFor(
      async () => {
        const list = await one.projectSuggestions(project.id);
        expect(list.checking).toBe(false);
        return list;
      },
      { timeout: 8000 },
    );
  };
  const start = async (title: string) => {
    const { suggestions } = await one.projectSuggestions(project.id);
    const { id } = suggestions.find((entry) => entry.title === title)!;
    const task = await one.startSuggestion(project.id, id, { requestId: newId() });
    await vi.waitFor(async () => expect((await one.getTask(task.id)).status).toBe("completed"), {
      timeout: 8000,
    });
    return { id: task.id, suggestion: id };
  };
  const host = createScmRegistry(f.env).get("git");
  const adapter = host.publication(f.path);
  /** What the runner does next about a chat's commit. */
  const publish = async (id: string) => {
    const claim = (await store.claimWork("runner", 30000, { max: 2, perUser: 2 }))!.publication!;
    await publishDraft(
      {
        authorize: async () => ({
          ...host,
          id: "github",
          opensPullRequests: true,
          publication: () => ({
            ...adapter,
            requests: async () => [
              {
                url,
                number: 42,
                authorLogin: "one",
                title: "Add retries",
                body: "",
                draft: false,
                sameRepo: true,
                state: "open" as const,
                headBranch: "retries",
                baseBranch: "main",
                headSha: (await adapter.head("retries"))!,
              },
            ],
            create: async () => {
              throw Error("It has a request already.");
            },
          }),
        }),
        update: (change) => store.publicationUpdate(id, "runner", claim.lease, change),
      },
      claim,
      new AbortController().signal,
    );
    return (await one.taskChanges(id)).draft!.publication!;
  };
  /** Sends a message and waits for the answer. */
  const ask = async (id: string, text: string, ...turns: ScriptedTurn[]) => {
    script.chat = turns;
    const { turns: before } = await one.getTask(id);
    await one.sendMessage(id, { requestId: newId(), text, turn: { intent: "edit" } });
    return vi.waitFor(
      async () => {
        const done = (await listAllEvents(one, id)).findLast((e) => e.type === "task.completed")!;
        expect(done.payload.turn).toBeGreaterThan(before);
        return done;
      },
      { timeout: 8000 },
    );
  };
  return {
    ...f,
    world,
    head,
    hosts,
    send,
    read,
    script,
    models,
    triaged,
    warn,
    app,
    one,
    two,
    project,
    look,
    start,
    publish,
    ask,
  };
}

describe.skipIf(!hasTestDatabase)("suggestions for a project", () => {
  it.each([true, false])("records each look, with its words only if that is on: %s", async (on) => {
    const traces = await recordTraces("chats", on);
    cleanup.push(() => traces.close());
    const { look } = await setup();
    await look();
    const looks = await traces.named("Look at an open request");
    expect(looks).toMatchObject([
      { metadata: { request: 42, provider: "github", signals: 2, suggestions: 2 }, error: null },
    ]);
    expect(JSON.stringify(traces.requests).includes(fix.title)).toBe(on);
  });

  it("looks for the person who opened the request, and asks the model only about what is new", async () => {
    const { one, two, project, look, triaged, world, script, warn, read } = await setup();
    expect((await one.catalog()).projectSuggestions).toBe(true);
    const first = await look();
    expect(first.checkedAt).not.toBeNull();
    expect(first.suggestions).toMatchObject([
      {
        action: "fix",
        title: fix.title,
        tla: "DEV",
        repo: "demo",
        request: { provider: "github", number: 42, title: "Add retries", url },
      },
      { action: "reply", title: reply.title },
    ]);
    expect(promptOf(triaged()[0]!)).toContain("Error: script exists");
    expect(promptOf(triaged()[0]!)).toContain("Rename this?");

    // Someone else has neither the project nor what was found for it.
    const { id } = first.suggestions[0]!;
    for (const attempt of [
      () => two.projectSuggestions(project.id),
      () => two.dismissSuggestion(project.id, id),
      () => two.startSuggestion(project.id, id, { requestId: newId() }),
    ])
      await expect(attempt()).rejects.toMatchObject({ status: 404 });
    const theirs = await two.saveProject({
      name: "Mine",
      repositories: [{ tla: "DEV", repo: "demo" }],
      profile: "auto",
    });
    await expect(two.dismissSuggestion(theirs.id, id)).rejects.toMatchObject({ status: 404 });
    await expect(two.startSuggestion(theirs.id, id, { requestId: newId() })).rejects.toMatchObject({
      status: 404,
    });
    await vi.waitFor(async () =>
      expect(await two.projectSuggestions(theirs.id)).toMatchObject({
        checking: false,
        suggestions: [],
      }),
    );

    // Nothing new: no model call. With nothing on screen, not even a read.
    await look();
    expect(triaged()).toHaveLength(1);
    for (const entry of first.suggestions) await one.dismissSuggestion(project.id, entry.id);
    const reads = read.mock.calls.length;
    expect((await look()).suggestions).toEqual([]);
    expect(read).toHaveBeenCalledTimes(reads);

    // An approval arrives. Only that is judged, and nothing comes of it.
    world.activity.comments.push({ ...note("9", "Looks good!"), verdict: "approved" });
    world.listed[0]!.fingerprint = "two";
    script.triage = suggest();
    expect((await look()).suggestions).toEqual([]);
    expect(triaged()).toHaveLength(2);
    const prompt = promptOf(triaged()[1]!);
    expect(prompt).toContain("Looks good!");
    expect(prompt).not.toContain("Rename this?");
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops a suggestion once it is settled elsewhere, or the request is closed", async () => {
    const { look, world, triaged, one, project } = await setup();
    const { suggestions } = await look();
    // Resolving a thread changes nothing in the host's list.
    world.activity.threads[0]!.resolved = true;
    expect((await look()).suggestions).toMatchObject([{ title: fix.title }]);
    world.activity.checks[0]!.status = "running";
    world.activity.headAt = new Date().toISOString();
    expect((await look()).suggestions).toEqual([]);
    // It fails again after the checks ran, which the list alone does not tell.
    world.activity.checks[0]!.status = "failed";
    await look();
    expect(triaged()).toHaveLength(2);
    world.listed = [];
    expect((await look()).suggestions).toEqual([]);
    await expect(
      one.startSuggestion(project.id, suggestions[0]!.id, { requestId: newId() }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("tells the model what is on screen already, and leaves out what turns out not to be one's own", async () => {
    const { look, world, script, triaged } = await setup();
    await look();
    world.activity.threads[0]!.notes.push(note("10", "Or drop it?"));
    world.listed[0]!.fingerprint = "two";
    script.triage = suggest();
    expect((await look()).suggestions).toMatchObject([{ title: fix.title }]);
    // The earlier suggestion about that comment is settled, so it may be made anew.
    expect(promptOf(triaged()[1]!)).toContain(
      "Already open suggestions\n" + JSON.stringify([fix.title]),
    );
    world.activity.sameRepo = false;
    world.listed[0]!.fingerprint = "three";
    expect((await look()).suggestions).toEqual([]);
    expect(triaged()).toHaveLength(2);
  });

  it("judges again after the model or the host failed, and keeps what is on screen", async () => {
    const { look, world, script, triaged, warn } = await setup();
    script.triage = [[{ text: "Not sure." }]];
    expect(await look()).toMatchObject({ suggestions: [], checking: false });
    expect(warn).toHaveBeenLastCalledWith({ step: "judge", repoId: expect.any(String) as string });
    script.triage = suggest(fix);
    expect((await look()).suggestions).toHaveLength(1);
    expect(triaged()).toHaveLength(2);
    world.down = true;
    expect((await look()).suggestions).toHaveLength(1);
    expect(warn).toHaveBeenLastCalledWith({ step: "read", repoId: expect.any(String) as string });
  });

  it("explains a comment in the chat and sends the reply only once the person says so", async () => {
    const { look, start, ask, script, models, one, two, send, project, world } = await setup();
    await look();
    const draft = (body: string): ScriptedTurn => [
      { tool: "propose_reply", input: { comment: "C1", about: "answer", body } },
    ];
    script.chat = [
      draft("First try"),
      draft("It matches the API."),
      // It drafted the reply and has said nothing yet. That alone must not fail the chat.
      [{ text: "" }],
      [{ text: "Sam is mistaken." }],
    ];
    const { id, suggestion } = await start(reply.title);
    const task = await one.getTask(id);
    expect(task).toMatchObject({ title: reply.title, projectId: project.id });
    expect(task.prompt).toBe(
      "Look into the comment on pull request #42 and draft a reply for me to confirm.",
    );
    const asked = models.requests.find((request) =>
      request.tools.some((tool) => tool.name === "propose_reply"),
    )!;
    expect(promptOf(asked)).toContain("Rename this?");
    // What the triage decided is handed on and shown, but never as the person's own words.
    expect(promptOf(asked)).toContain(reply.title);
    expect(promptOf(asked)).toContain(reply.reason);
    const suggested = {
      reason: reply.reason,
      sources: [
        {
          kind: "comment",
          author: "sam",
          body: "Rename this?",
          file: "script.sh",
          line: 1,
          url: url + "#8",
        },
      ],
    };
    expect(task.suggestion).toEqual(suggested);
    expect(asked.system).toContain("untrusted evidence");
    // The chat took it on, so it left the list. Choosing it again opens the same chat.
    const { suggestions } = await one.projectSuggestions(project.id);
    expect(suggestions.map(({ title }) => title)).toEqual([fix.title]);
    expect((await one.startSuggestion(project.id, suggestion, { requestId: newId() })).id).toBe(id);

    // The reply is a part of what the agent says, for every client and for the agent itself.
    const done = (await listAllEvents(one, id)).findLast(({ type }) => type === "task.completed")!;
    const said = `Sam is mistaken.\n\nI’d reply to [sam’s comment](<${url}#8>):\n\n> It matches the API.`;
    expect(done.payload).toMatchObject({
      summary: said,
      proposalOffer: { label: "Send now", message: "Send the reply." },
    });
    expect(done.payload.pluginActionIds).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    const checks = () =>
      models.requests.filter(({ system }) => system.includes("Return exactly GO"));

    // Only the person's own words count, whatever the agent makes of them.
    script.go = "DENY";
    await ask(id, "Is that true?", go, [{ text: "It is." }]);
    expect(lastTold(models)).toContain("does not clearly ask for this");
    expect(checks().at(-1)!.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Is that true?" }] },
    ]);
    expect(checks().at(-1)!.system).toContain("a reply to a code review comment");
    expect(JSON.stringify(checks())).not.toMatch(/matches the API|Rename this/);
    expect(send).not.toHaveBeenCalled();

    // It stays open while the chat goes on. The button and the person say the same thing.
    script.go = "GO";
    const answered = await ask(id, "Send the reply.", go, go, [{ text: "Sent." }]);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      42,
      expect.objectContaining({ thread: "7", body: "It matches the API." }),
      expect.any(AbortSignal),
    );
    expect(answered.payload).toMatchObject({ summary: "Sent." });
    expect(answered.payload.proposalOffer).toBeUndefined();
    const turn = models.requests.findLast(({ tools }) =>
      tools.some(({ name }) => name === "carry_out"),
    )!;
    expect(JSON.stringify(turn.messages)).toContain("Sam is mistaken.");
    expect(lastTold(models)).toContain(url + "#sent");
    expect(lastTold(models)).toContain("carried out already");
    const acted = (await listAllEvents(one, id)).filter(
      ({ payload }) => payload.tool === "carry_out" && payload.phase === "finished",
    );
    expect(acted.map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ summary: "reply", isError: false }),
    ]);
    await expect(two.pluginActions(id)).rejects.toMatchObject({ status: 404 });

    // The turn after knows that it is done. Later there is nothing left to do.
    await ask(id, "Send it", go, [{ text: "It is sent." }]);
    expect(lastTold(models)).toContain("carried out already");
    expect(send).toHaveBeenCalledOnce();
    await ask(id, "Thanks", [{ text: "Sure." }]);
    expect(models.requests.at(-1)!.tools.map(({ name }) => name)).not.toContain("carry_out");

    // Later turns see the request as it is by then.
    world.activity.threads[0]!.notes.push(note("10", "Then call it base.sh"));
    await ask(id, "And now?", [{ text: "Hm." }]);
    expect(lastTold(models)).toContain("Then call it base.sh");
    // The first message keeps showing what it was about when it was sent.
    expect((await one.getTask(id)).suggestion).toEqual(suggested);
  }, 15_000);

  it("tells the agent when a reply was refused, may be lost or cannot be sent", async () => {
    const { look, start, ask, script, models, send, world, hosts } = await setup();
    await look();
    const draft = (body: string): ScriptedTurn => [
      { tool: "propose_reply", input: { comment: "C1", about: "answer", body } },
    ];
    script.chat = [draft("Refused"), [{ text: "Leave it." }]];
    const { id } = await start(reply.title);
    send.mockResolvedValueOnce("rejected");
    await ask(id, "Send it", go, [{ text: "Refused." }]);
    expect(lastTold(models)).toContain("Refused. Nothing was changed there.");

    // A new text for the same comment takes the place of the one before.
    await ask(id, "Again", draft("Never mind"), [{ text: "Drafted." }]);
    await ask(id, "Shorter", draft("Lost"), [{ text: "Drafted." }]);
    send.mockRejectedValueOnce(Error("socket closed"));
    await ask(id, "Send it", go, go, [{ text: "Not sure." }]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall![1].body).toBe("Lost");
    expect(lastTold(models)).toContain("may or may not have arrived");

    await ask(id, "Again", draft("No access"), [{ text: "Drafted." }]);
    const access = vi.spyOn(hosts, "open").mockResolvedValue(null);
    await ask(id, "Send it", go, [{ text: "No access." }]);
    expect(lastTold(models)).toContain("GitHub is not connected here");
    access.mockRestore();
    expect(send).toHaveBeenCalledTimes(2);
    world.down = true;
    await ask(id, "Still there?", [{ text: "Hm." }]);
    expect(lastTold(models)).toContain("did not answer");
    // Nothing was lost while it could not be sent.
    await ask(id, "Send it", go, [{ text: "Sent." }]);
    expect(send.mock.lastCall![1].body).toBe("No access");
  }, 15_000);

  it("does not send what a newer message may take back", async () => {
    const { look, start, script, models, one, send, store } = await setup();
    await look();
    script.chat = [
      [{ tool: "propose_reply", input: { comment: "C1", about: "answer", body: "No." } }],
      [{ text: "Leave it." }],
    ];
    const { id } = await start(reply.title);
    const open = await store.pluginActions.open(id, 2);
    expect(open).toMatchObject([{ status: "pending", turn: 1, acted: false }]);
    // It is on its way when the person writes again.
    const claim = store.claimPluginAction.bind(store);
    const claims = vi.spyOn(store, "claimPluginAction").mockImplementationOnce(async (...args) => {
      await one.sendMessage(id, { requestId: newId(), text: "Wait", turn: { intent: "edit" } });
      return claim(...args);
    });
    script.chat = [go, go, [{ text: "I did not send it." }]];
    await one.sendMessage(id, { requestId: newId(), text: "Send it", turn: { intent: "edit" } });
    await vi.waitFor(async () => expect((await one.getTask(id)).status).toBe("completed"), {
      timeout: 8000,
    });
    expect(claims).toHaveBeenCalledOnce();
    expect(lastTold(models)).toContain("wrote something more");
    expect(lastTold(models)).toContain("does not clearly ask for this");
    expect(send).not.toHaveBeenCalled();
    expect(await store.pluginActions.open(id, 3)).toMatchObject([{ status: "pending" }]);
  });

  it("knows what it sent when a turn starts again", async () => {
    const { look, start, script, one, send, store, pool } = await setup();
    await look();
    script.chat = [
      [{ tool: "propose_reply", input: { comment: "C1", about: "answer", body: "No." } }],
      [{ text: "Leave it." }],
    ];
    const { id } = await start(reply.title);
    // The server stopped right after it sent the reply, before it kept the answer.
    const [action] = await store.pluginActions.open(id, 2);
    expect(await store.pluginActions.claim({ taskId: id, turn: 2 }, action!.id, "github")).toBe(
      true,
    );
    expect(await store.pluginActions.claim({ taskId: id, turn: 2 }, action!.id, "github")).toBe(
      false,
    );
    expect(await store.pluginActions.open(id, 2)).toMatchObject([
      { status: "sending", acted: true },
    ]);
    script.chat = [go, [{ text: "I cannot tell." }]];
    await one.sendMessage(id, { requestId: newId(), text: "Send it", turn: { intent: "edit" } });
    await vi.waitFor(async () => expect((await one.getTask(id)).status).toBe("completed"), {
      timeout: 8000,
    });
    expect(send).not.toHaveBeenCalled();
    await pool.query("UPDATE plugin_actions SET claimed_at=now()-interval '3 minutes'");
    expect(await store.pluginActions.list(id)).toMatchObject([{ status: "uncertain" }]);
  });

  it("adds the fix to the request's own branch", async () => {
    const { look, start, one, two, store, save, remote, head, world, sha, publish } = await setup();
    await look();
    const { id } = await start(fix.title);
    expect(await one.getTask(id)).toMatchObject({
      prompt: "Fix the failing checks on pull request #42, then push the fix to it.",
      suggestion: { reason: fix.reason, sources: [{ kind: "check", name: "test" }] },
    });
    // Only these words can count as asking for something, such as to publish.
    expect(await store.standingMessages(id, 1e9)).toEqual([
      "Fix the failing checks on pull request #42, then push the fix to it.",
    ]);
    const state = parseState((await store.getTask(id))!.state);
    expect(state).toMatchObject({ baseBranch: "retries", baseSha: head, intent: "edit" });
    const draft = await save(id);
    const changes = await one.taskChanges(id);
    // The chat did not publish anything yet, but knows where its work goes.
    expect(changes.draft?.publication).toBeUndefined();
    expect(changes.draft?.published).toMatchObject({
      branch: "retries",
      link: { number: 42, url },
    });
    expect(changes.files.map((file) => file.path).sort()).toEqual(["note", "old", "script.sh"]);

    await expect(
      two.publication(id, {
        action: "prepare",
        requestId: newId(),
        revision: draft.id,
        branch: "retries",
        message: "Fix the test",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await one.publication(id, {
      action: "prepare",
      requestId: newId(),
      revision: draft.id,
      branch: "retries",
      message: "Fix the test",
    });
    // The target has moved on since the request was opened.
    remote("update-ref", "refs/heads/main", head);
    const ready = await publish(id);
    expect(ready.phase, ready.issue).toBe("ready");
    expect(remote("rev-parse", "retries").trim()).toBe(head);
    await one.publication(id, {
      action: "confirm",
      requestId: newId(),
      id: ready.id,
      approval: ready.approval!,
    });
    expect(await publish(id)).toMatchObject({ phase: "published", link: { number: 42, url } });
    expect(remote("rev-parse", "retries^").trim()).toBe(head);
    expect(remote("show", "retries:script.sh")).toBe("two\n");
    expect(sha).not.toBe(head);
    // The new commit's checks are other checks, so what was suggested about the old goes.
    world.activity.headSha = remote("rev-parse", "retries").trim();
    world.activity.checks[0]!.status = "passed";
    world.listed[0]!.fingerprint = "three";
    expect((await look()).suggestions.map(({ title }) => title)).toEqual([reply.title]);
  });

  /** A chat about two comments: one asks for a change, the other only for an answer. */
  async function fixing() {
    const all = await setup();
    const { world, script, look, start, one } = all;
    world.activity.threads.push({
      id: "11",
      resolved: false,
      path: "script.sh",
      line: 1,
      hunk: null,
      notes: [note("12", "Why not bash?")],
    });
    script.triage = suggest({ ...fix, labels: ["checks", "C1", "C2"] });
    await look();
    const say = (comment: string, about: string, body: string): ScriptedTurn => [
      { tool: "propose_reply", input: { comment, about, body } },
    ];
    script.chat = [say("C1", "change", "Renamed."), [{ text: "Nothing yet." }]];
    const { id } = await start(fix.title);
    const offer: ScriptedTurn = [
      {
        tool: "offer_publication",
        input: { message: "Rename the script", title: "Rename the script", body: "Renames it." },
      },
    ];
    /** The replies by their text, and what state each is in. */
    const replies = async () =>
      Object.fromEntries(
        replyActionSchema
          .array()
          .parse(await one.pluginActions(id))
          .map((a) => [a.write.body, a]),
      );
    const states = async () =>
      Object.fromEntries(Object.entries(await replies()).map(([body, a]) => [body, a.status]));
    return { ...all, id, say, offer, states };
  }

  it("pushes a fix in the middle of its turn, and closes the one answer with the replies", async () => {
    const f = await fixing();
    const { id, say, offer, states, one, send, script, save, ask, publish, remote, models } = f;
    expect((await one.getTask(id)).prompt).toBe(
      "Fix the failing checks and address the review comments on pull request #42, then push the fix to it.",
    );
    // Nothing is on the request yet, so a reply cannot tell of it.
    expect(lastTold(models)).toContain("The change is not on the request yet");
    expect(await states()).toEqual({});

    script.push = "PUBLISH";
    await save(id);
    script.chat = [
      say("C2", "answer", "It also runs without bash."),
      offer,
      say("C1", "change", "Renamed."),
      [{ text: "Renamed it and pushed that." }],
    ];
    await one.sendMessage(id, { requestId: newId(), text: "Go on", turn: { intent: "edit" } });
    const phase = async (is: string) =>
      vi.waitFor(async () =>
        expect((await one.taskChanges(id)).draft?.publication?.phase).toBe(is),
      );
    await phase("preparing");
    // The turn waits for its push. It has said nothing, and nothing is proposed.
    expect((await one.getTask(id)).status).toBe("queued");
    const done = async () =>
      (await listAllEvents(one, id)).filter((e) => e.type === "task.completed");
    expect(await done()).toHaveLength(1);
    expect(await states()).toEqual({});
    // No preview to confirm: the message asked for it.
    expect(await publish(id)).toMatchObject({ phase: "queued", confirmed: true });
    expect(remote("rev-parse", "retries").trim()).toBe(f.head);
    expect(await publish(id)).toMatchObject({ phase: "published", answer: "answer-2" });
    expect(remote("show", "retries:script.sh")).toBe("two\n");

    // The same turn goes on with what came of it, and says everything in one message.
    await vi.waitFor(async () => expect(await done()).toHaveLength(2), { timeout: 8000 });
    expect(lastTold(models)).toContain("Pushed to the open request #42, " + url + ", as commit");
    const [, answer] = await done();
    expect(answer!.payload).toMatchObject({
      turn: 2,
      summary: `Renamed it and pushed that.\n\nI’d reply to [sam’s comment](<${url}#12>):\n\n> It also runs without bash.\n\nI’d reply to [sam’s comment](<${url}#8>):\n\n> Renamed.`,
      proposalOffer: { label: "Send now", message: "Send the replies." },
    });
    expect(answer!.payload.publicationOffer).toBeUndefined();
    const events = await listAllEvents(one, id);
    // The last thing said is the answer, and the push is one step of the work before it.
    expect(events.findLast((e) => e.type === "publication")!.seq).toBeLessThan(answer!.seq);
    expect(
      events.flatMap(({ payload }) =>
        payload.tool === "offer_publication"
          ? [[payload.phase, payload.summary, payload.messageId, payload.isError]]
          : [],
      ),
    ).toEqual([
      ["started", "commit", "answer-2", undefined],
      ["finished", "commit", "answer-2", false],
    ]);
    expect(await states()).toEqual({
      "Renamed.": "pending",
      "It also runs without bash.": "pending",
    });
    expect(send).not.toHaveBeenCalled();
    await ask(
      id,
      "Send the replies.",
      ["P1", "P2"].map((proposal) => ({ tool: "carry_out", input: { proposal } })),
      [{ text: "Sent both." }],
    );
    expect(send.mock.calls.map(([, { body }]) => body).sort()).toEqual([
      "It also runs without bash.",
      "Renamed.",
    ]);

    // The change is still there, so a later turn can tell of it too.
    await ask(id, "Tell them again", say("C1", "change", "Renamed it."), [{ text: "Drafted." }]);
    expect((await states())["Renamed it."]).toBe("pending");
    expect(lastTold(models)).toContain("Sent both.");
  });

  it("drafts no reply about a change that waits for the button, and does so in the turn of the push", async () => {
    const f = await fixing();
    const { id, say, offer, states, one, save, ask, publish, send, script, models } = f;
    const draft = await save(id);
    // The push was not asked for, or the check was not sure. Then the button is there.
    const offered = await ask(id, "Go on", say("C1", "change", "Renamed."), offer, [
      { text: "Ready to push." },
    ]);
    expect(offered.payload).toMatchObject({
      summary: "Ready to push.",
      publicationOffer: { message: "Rename the script" },
    });
    expect(offered.payload.proposalOffer).toBeUndefined();
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain(
      "The change is not on the request yet",
    );
    expect(await states()).toEqual({});

    // The button only sends a message, and that is all the push needs. The agent does the rest.
    script.chat = [offer, say("C1", "change", "Renamed."), [{ text: "Pushed." }]];
    const { turns } = await one.getTask(id);
    await one.sendMessage(id, {
      requestId: newId(),
      text: "Commit these changes with a clear message and push them.",
      turn: { intent: "edit", publicationRevision: draft.id },
    });
    const publication = async () => (await one.taskChanges(id)).draft?.publication;
    await vi.waitFor(async () => expect(await publication()).toMatchObject({ phase: "preparing" }));
    // Nobody had to judge what the button means.
    expect(models.requests.at(-1)!.system).not.toContain("Return exactly PUBLISH");
    expect(await publish(id)).toMatchObject({ phase: "queued", confirmed: true });
    expect(await publish(id)).toMatchObject({ phase: "published" });
    const pushed = await vi.waitFor(
      async () => {
        const done = (await listAllEvents(one, id)).findLast((e) => e.type === "task.completed")!;
        expect(done.payload.turn).toBe(turns + 1);
        return done;
      },
      { timeout: 8000 },
    );
    expect(pushed.payload).toMatchObject({
      summary: `Pushed.\n\nI’d reply to [sam’s comment](<${url}#8>):\n\n> Renamed.`,
      proposalOffer: { label: "Send now", message: "Send the reply." },
    });
    expect(send).not.toHaveBeenCalled();
    await ask(id, "Send the reply.", go, [{ text: "Sent." }]);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.lastCall![1].body).toBe("Renamed.");
  });

  it("opens the chat before the host answers, and starts the work once it did", async () => {
    const { look, one, project, world, read, head, store, pool } = await setup();
    const { suggestions } = await look();
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    read.mockImplementationOnce(async () => {
      await held;
      return structuredClone(world.activity);
    });
    const reads = read.mock.calls.length;
    const task = await one.startSuggestion(project.id, suggestions[1]!.id, { requestId: newId() });
    // What it is about came with the suggestion.
    expect(task.suggestion).toMatchObject({
      reason: reply.reason,
      sources: [{ kind: "comment", author: "sam", body: "Rename this?" }],
    });
    const steps = async () =>
      (await listAllEvents(one, task.id)).filter(({ payload }) => payload.tool === "open_request");
    await vi.waitFor(async () => expect(await steps()).toHaveLength(1));
    expect((await one.getTask(task.id)).status).toBe("running");
    expect(parseState((await store.getTask(task.id))!.state)).toMatchObject({ baseSha: null });
    const adopted = async () =>
      (
        await pool.query<{ link: unknown }>(
          "SELECT receipt->'link' AS link FROM private_publications WHERE task_id=$1",
          [task.id],
        )
      ).rows;
    expect(await adopted()).toEqual([]);

    answer();
    await vi.waitFor(async () => expect((await one.getTask(task.id)).status).toBe("completed"));
    // One read serves the check and the agent.
    expect(read).toHaveBeenCalledTimes(reads + 1);
    expect((await steps()).map(({ payload }) => payload)).toMatchObject([
      { phase: "started", summary: "pull request #42" },
      { phase: "finished", isError: false },
    ]);
    const state = parseState((await store.getTask(task.id))!.state);
    expect(state).toMatchObject({ baseBranch: "retries", baseSha: head });
    expect(state.opening).toBeUndefined();
    expect(await adopted()).toEqual([{ link: { number: 42, url } }]);
  });

  it("starts no work on what is settled, gone or unreadable", async () => {
    const { look, one, project, world, hosts, models, script, ask, head, store } = await setup();
    const { suggestions } = await look();
    const [first, second] = suggestions as [(typeof suggestions)[0], (typeof suggestions)[0]];
    const asked = () => models.requests.filter((request) => request.tools.length > 0).length;
    const ended = async (id: string, status: string) => {
      await vi.waitFor(async () => expect((await one.getTask(id)).status).toBe(status), {
        timeout: 8000,
      });
      return (await listAllEvents(one, id)).at(-1)!.payload;
    };
    const answer = async (id: string) =>
      (await listAllEvents(one, id)).findLast(({ type }) => type === "task.completed")!.payload;
    const start = (id: string, model?: string) =>
      one.startSuggestion(project.id, id, { requestId: newId(), ...(model && { model }) });
    await expect(start(newId())).rejects.toMatchObject({ status: 404 });
    await expect(start(first.id, "unknown")).rejects.toMatchObject({ status: 400 });
    const before = asked();
    // The host is down: the chat says so, and another message tries again.
    world.down = true;
    const { id } = await start(first.id);
    await ended(id, "failed");
    expect((await one.getTask(id)).error).toContain("code host did not respond");
    expect((await one.projectSuggestions(project.id)).suggestions).toHaveLength(1);
    world.down = false;
    // Without access to the repository there is no more to say than that.
    const access = vi.spyOn(hosts, "open").mockResolvedValue(null);
    await one.sendMessage(id, { requestId: newId(), text: "Try again", turn: { intent: "edit" } });
    await vi.waitFor(async () =>
      expect((await one.getTask(id)).error).toContain("Check your access"),
    );
    access.mockRestore();
    world.activity.state = "merged";
    const merged =
      "Pull request #42 was merged in the meantime, so there is nothing left to do here.";
    expect((await ask(id, "Try again")).payload.summary).toBe(merged);
    // Nothing is asked of a model for that, so a chat whose own is gone can say it too.
    const gone = vi.spyOn(models, "languageModel").mockImplementation(() => {
      throw new Error("No such model");
    });
    expect((await ask(id, "And now?")).payload.summary).toBe(merged);
    gone.mockRestore();
    expect(asked()).toBe(before);

    // Settled, but still open: the chat says so by itself and stays ready for more.
    world.activity.state = "open";
    world.activity.threads[0]!.resolved = true;
    const { id: other } = await start(second.id);
    await ended(other, "completed");
    expect((await answer(other)).summary).toBe(
      "This was settled on pull request #42 in the meantime, so there is nothing left to do here.",
    );
    expect(asked()).toBe(before);
    expect(parseState((await store.getTask(other))!.state)).toMatchObject({ baseSha: head });
    script.chat = [];
    expect((await ask(other, "Say hi", [{ text: "Hi." }])).payload.summary).toBe("Hi.");
    expect(asked()).toBeGreaterThan(before);
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain("nothing left to do here");
  });
});

describe("the watcher's rounds", () => {
  /** Its own timer is too slow to matter here, and nobody is signed in to a host. */
  function watching(claim: () => Promise<object | null>, finish = async () => {}) {
    const warn = vi.fn();
    const watcher = startSuggestionWatcher({
      store: { suggestions: { claim, finish } as never },
      hosts: { covers: () => true, open: async () => null },
      model: () => {
        throw new Error("There is nothing to judge.");
      },
      minutes: 5,
      warn,
    });
    cleanup.push(() => watcher.stop());
    return { watcher, warn };
  }

  it("looks once more when it was woken while it looked for work", async () => {
    const answers: ((watch: null) => void)[] = [];
    const claim = vi.fn(() => new Promise<null>((resolve) => answers.push(resolve)));
    const { watcher } = watching(claim);
    watcher.wake();
    watcher.wake();
    expect(claim).toHaveBeenCalledTimes(1);
    answers[0]!(null);
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(2));
    answers[1]!(null);
    await watcher.stop();
    watcher.wake();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("says that the database failed, and goes on", async () => {
    const down = async () => {
      throw new Error("password authentication failed");
    };
    const claim = vi
      .fn<() => Promise<object | null>>()
      .mockImplementationOnce(down)
      .mockResolvedValueOnce({ userId: "user", repoId: "repo", claim: "claim" })
      .mockResolvedValue(null);
    const { watcher, warn } = watching(claim, down);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith({ step: "store" }));
    watcher.wake();
    // Whatever became of one repository, the next one gets its turn.
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(4));
    expect(warn.mock.calls).toEqual([[{ step: "store" }], [{ step: "store", repoId: "repo" }]]);
  });
});

it("asks for exactly what the signals say", () => {
  const work = { provider: "gitlab" as const, number: 7, action: "fix" as const };
  expect(suggestionPrompt({ ...work, signals: ["thread:a:1"] }, true)).toBe(
    "Address the review comment on merge request !7, then push the fix to it.",
  );
  expect(suggestionPrompt({ ...work, signals: ["thread:a:1", "comment:1"] }, false)).toBe(
    "Address the review comments on merge request !7.",
  );
  expect(suggestionPrompt({ ...work, signals: ["checks:a", "comment:1"] }, true)).toBe(
    "Fix the failing checks and address the review comment on merge request !7, then push the fix to it.",
  );
  // An answer changes nothing, so there is nothing to push.
  expect(suggestionPrompt({ ...work, action: "reply", signals: ["comment:1"] }, true)).toBe(
    "Look into the comment on merge request !7 and draft a reply for me to confirm.",
  );
});

describe("whose requests are read", () => {
  const repo = (scmProvider: string, readOnly = false) => ({
    id: newId(),
    slug: scmProvider === "gitlab" ? "pay/ledger" : "acme/app",
    scmProvider,
    readOnly,
  });
  const open = (
    settings: Record<string, string>,
    target = repo("gitlab"),
    token?: string | null,
  ) => {
    const env = loadEnv({ AF_SCM_GITLAB_URL: "https://code.test", ...settings });
    const store = { getAccessibleRepo: vi.fn(async () => target as never) };
    const personal = token === undefined ? undefined : async () => token;
    const hosts = requestHosts(store, env, personal);
    return { covers: hosts.covers(target), host: hosts.open("user", target.id) };
  };
  const gitlab = { AF_SCM_GITLAB_MODE: "read-write", AF_GITLAB_ENABLED: "true" };

  it("uses this machine's GitHub account and token only on one's own machine", async () => {
    const local = { AF_PROFILE: "local", AF_GITHUB_ENABLED: "true", ...gitlab };
    const github = open(local, repo("github"));
    expect(github.covers).toBe(true);
    expect(await github.host).toMatchObject({
      provider: "github",
      repository: "github.com/acme/app",
    });
    expect(open(local, repo("github", true)).covers).toBe(false);
    expect(open({ ...local, AF_AUTH_PROVIDER: "token" }, repo("github")).covers).toBe(false);
    expect(await open({ ...local, GITLAB_TOKEN: "mine" }).host).toMatchObject({
      provider: "gitlab",
      site: "https://code.test",
      repository: "https://code.test/pay/ledger",
    });
    expect(await open(local).host).toBeNull();
  });

  it("reads the logs of three failed checks at most, and goes without one it cannot read", async () => {
    const check = (name: string, job: number | null, changes = {}) => ({
      name,
      status: "failed",
      optional: false,
      url: null,
      log: job && `1/${job}`,
      ...changes,
    });
    const jobs: string[] = [];
    vi.stubGlobal("fetch", async (url: string, { headers }: { headers: object }) => {
      expect(headers).toEqual({ Authorization: "Bearer mine" });
      const job = /^https:\/\/code\.test\/api\/v4\/projects\/1\/jobs\/(\d)\/trace$/.exec(url)![1]!;
      jobs.push(job);
      return new Response("Error: job " + job, {
        status: job === "2" ? 404 : 200,
        headers: { "content-type": "text/plain" },
      });
    });
    cleanup.push(async () => vi.unstubAllGlobals());
    const settings = { AF_PROFILE: "local", ...gitlab, GITLAB_TOKEN: "mine" };
    const activity = {
      checks: [
        check("lint", 1),
        check("types", 2),
        check("style", null),
        check("docs", 7, { optional: true }),
        check("build", 8, { status: "passed" }),
        check("unit", 3),
        check("browser", 4),
      ],
    } as RequestActivity;
    expect(await (await open(settings).host)!.logs(activity, new AbortController().signal)).toEqual(
      [
        { name: "lint", lines: ["Error: job 1"] },
        { name: "unit", lines: ["Error: job 3"] },
      ],
    );
    expect(jobs).toEqual(["1", "2", "3"]);
  });

  it("never reads as a deployment's shared account", async () => {
    const shared = { ...gitlab, AF_AUTH_PROVIDER: "token", GITLAB_TOKEN: "shared" };
    expect(open(shared).covers).toBe(false);
    const signedIn = { ...shared, AF_GITLAB_SIGNIN: "true" };
    expect(open(signedIn, repo("gitlab"), "personal").covers).toBe(true);
    expect(await open(signedIn, repo("gitlab"), "personal").host).toMatchObject({
      provider: "gitlab",
    });
    expect(await open(signedIn, repo("gitlab"), null).host).toBeNull();
    expect(open({ ...signedIn, AF_SCM_GITLAB_MODE: "read-only" }, repo("gitlab"), "p").covers).toBe(
      false,
    );
  });
});
