import { describe, expect, it, vi } from "vitest";
import {
  checksRunning,
  evidenceText,
  logExcerpt,
  requestSignals,
  signalEvidence,
  suggestForRequest,
  suggestionSources,
  type ActivityNote,
  type RequestActivity,
} from "../src";
import {
  replyTool,
  withReplies,
  requestContext,
  requestPolicy,
  type ChatRequest,
} from "../src/agent/request-work";
import { requestReplyBodySchema } from "../src/suggestion-contract";
import { promptOf, ScriptedModel, type ScriptedTurn } from "../src/testing";

const sha = "a".repeat(40);
const note = (id: string, body: string, mine = false): ActivityNote => ({
  id,
  author: mine ? "me" : "sam",
  mine,
  body,
  at: "2026-12-25T10:00:00Z",
  url: "https://github.com/acme/app/pull/42#" + id,
});
const activity = (changes: Partial<RequestActivity> = {}): RequestActivity => ({
  provider: "github",
  number: 42,
  title: "Add retries",
  url: "https://github.com/acme/app/pull/42",
  state: "open",
  draft: false,
  mine: true,
  sameRepo: true,
  sourceBranch: "retries",
  targetBranch: "main",
  headSha: sha,
  headAt: "2026-12-25T09:00:00Z",
  description: "",
  checks: [],
  threads: [],
  comments: [],
  ...changes,
});
const check = (
  name: string,
  status: RequestActivity["checks"][number]["status"],
  optional = false,
) => ({
  name,
  status,
  optional,
  url: null,
  log: null,
});
const thread = (id: string, notes: ActivityNote[], resolved = false) => ({
  id,
  resolved,
  path: "src/retry.ts",
  line: 4,
  hunk: "@@ -1 +1 @@\n+retry()",
  notes,
});
const soon = Date.parse("2026-12-25T09:10:00Z");
const later = Date.parse("2026-12-25T11:00:00Z");

describe("what a request needs", () => {
  it("reports failed checks once the others are done, and waits no longer than an hour", () => {
    const going = activity({ checks: [check("test", "failed"), check("e2e", "running")] });
    expect(checksRunning(going, soon)).toBe(true);
    expect(requestSignals(going, soon)).toEqual([]);
    expect(requestSignals(going, later)).toEqual(["checks:" + sha]);
    expect(checksRunning({ ...going, headAt: null }, later)).toBe(true);
    const done = activity({ checks: [check("test", "failed"), check("e2e", "passed")] });
    expect(requestSignals(done, soon)).toEqual(["checks:" + sha]);
    expect(
      requestSignals(activity({ checks: [check("lint", "failed", true), check("a", "canceled")] })),
    ).toEqual([]);
  });

  it("follows open threads whose last word is someone else's, or that are notes to oneself", () => {
    const threads = [
      thread("asked", [note("1", "Why?"), note("2", "Because.", true), note("3", "Still?")]),
      thread("answered", [note("4", "Why?"), note("5", "Because.", true)]),
      thread("resolved", [note("6", "Why?")], true),
      thread("own", [note("7", "TODO: name this", true)]),
      thread("empty", []),
    ];
    expect(requestSignals(activity({ threads }))).toEqual(["thread:asked:3", "thread:own:7"]);
    expect(requestSignals(activity({ threads, state: "merged" }))).toEqual([]);
  });

  it("takes comments since the requester's own last one, and only the newest of many", () => {
    const comments = [
      note("1", "Old question"),
      note("2", "Answered", true),
      note("3", "New question"),
      note("4", "  "),
    ];
    expect(requestSignals(activity({ comments }))).toEqual(["comment:3"]);
    const many = Array.from({ length: 14 }, (_, i) => note(String(i), "Hello"));
    expect(requestSignals(activity({ comments: many }))).toHaveLength(10);
    expect(requestSignals(activity({ comments: many })).at(-1)).toBe("comment:13");
  });

  it("labels the evidence and says where an answer goes", () => {
    const seen = activity({
      checks: [{ ...check("test", "failed"), url: "https://ci.test/1" }, check("lint", "passed")],
      threads: [thread("t1", [note("1", "Cap this"), note("2", "Where?", true)])],
      comments: [{ ...note("9", "Please split this"), verdict: "changes_requested" as const }],
    });
    // The thread went on since the chat was started and is still found.
    const items = signalEvidence(
      seen,
      ["checks:old", "thread:t1:0", "comment:9", "comment:gone", "thread:gone:1"],
      [{ name: "test", lines: ["1 failed"] }],
    );
    expect(items.map(({ label, target }) => [label, target?.thread, target?.note.id])).toEqual([
      ["checks", undefined, undefined],
      ["C1", "t1", "1"],
      ["C2", null, "9"],
    ]);
    const text = evidenceText(seen, items);
    expect(text).toContain('"logExcerpt":["1 failed"]');
    expect(text).toContain('"verdict":"changes_requested"');
    expect(text).toContain('"author":"the user"');
    expect(text).not.toContain('"lint"');
  });

  it("leaves out what looks like a credential", () => {
    const secret = "ghp_" + "a1B2".repeat(9);
    const seen = activity({ title: secret, comments: [note("1", "Use " + secret)] });
    const text = evidenceText(seen, signalEvidence(seen, requestSignals(seen)));
    expect(text).not.toContain(secret);
    expect(text).toContain("may hold a credential");
  });
});

describe("what a suggestion is about, for its reader", () => {
  it("quotes the latest word of others with its place, and names the checks that failed", () => {
    const seen = activity({
      checks: [
        { ...check("test", "failed"), url: "https://ci.example.com/1" },
        // A host can link anything. Only a web page is worth a click.
        { ...check("scan", "failed"), url: "javascript:alert(1)" },
        check("lint", "passed"),
      ],
      threads: [thread("t1", [note("1", "Why?"), note("2", " Still? "), note("3", "Hm", true)])],
      comments: [{ ...note("9", "Split this."), author: null, url: null }],
    });
    expect(suggestionSources(seen, ["checks:" + sha, "thread:t1:2", "comment:9"])).toEqual([
      { kind: "check", name: "test", url: "https://ci.example.com/1" },
      { kind: "check", name: "scan" },
      {
        kind: "comment",
        author: "sam",
        body: "Still?",
        file: "src/retry.ts",
        line: 4,
        url: "https://github.com/acme/app/pull/42#2",
      },
      { kind: "comment", author: null, body: "Split this." },
    ]);
  });

  it("does not quote what a tool hides at the start of its comment", () => {
    const body = "<!-- some-bot:12 -->\n\n**Fails** at 0. Use `<!-- x -->`.";
    expect(suggestionSources(activity({ comments: [note("9", body)] }), ["comment:9"])).toEqual([
      expect.objectContaining({ body: "**Fails** at 0. Use `<!-- x -->`." }),
    ]);
  });

  it("leaves out a comment that may hold a credential, and keeps the rest short", () => {
    const secret = "ghp_" + "a1B2".repeat(9);
    const comments = [
      note("0", "Use " + secret),
      ...Array.from({ length: 11 }, (_, n) => note(String(n + 1), "x".repeat(5000))),
    ];
    const signals = comments.map(({ id }) => "comment:" + id);
    const sources = suggestionSources(activity({ comments }), signals);
    expect(sources).toHaveLength(10);
    expect(sources[0]).toMatchObject({ author: "sam", body: "" });
    expect(JSON.stringify(sources).length).toBeLessThan(25_000);
  });
});

describe("the triage", () => {
  const seen = activity({
    checks: [check("test", "failed")],
    threads: [thread("t1", [note("1", "Rename this?")])],
    comments: [note("9", "Looks good, thanks!")],
  });
  const items = signalEvidence(seen, requestSignals(seen));
  const suggestion = (changes: object) => ({
    labels: ["C1"],
    action: "reply",
    title: "Tell Sam why the name stays",
    reason: "Sam proposed a name.",
    reply: "It matches the API.",
    ...changes,
  });
  const ask = (...turns: ScriptedTurn[]) => {
    const models = new ScriptedModel(() => turns);
    return {
      models,
      result: suggestForRequest(models.languageModel("m"), seen, items, ["Open one"], {
        signal: AbortSignal.timeout(5000),
        effort: "low",
      }),
    };
  };
  const suggest = (...suggestions: object[]) => ask([{ tool: "suggest", input: { suggestions } }]);

  it("turns labels back into signals and keeps a reply's draft", async () => {
    const { models, result } = suggest(
      suggestion({ labels: ["checks"], action: "fix", title: "Fix\nthe test", reply: null }),
      suggestion({}),
    );
    expect(await result).toEqual([
      {
        signals: ["checks:" + sha],
        action: "fix",
        title: "Fix the test",
        reason: "Sam proposed a name.",
      },
      {
        signals: ["thread:t1:1"],
        action: "reply",
        title: "Tell Sam why the name stays",
        reason: "Sam proposed a name.",
        reply: "It matches the API.",
      },
    ]);
    const prompt = promptOf(models.requests[0]!);
    expect(prompt).toContain("pull request #42");
    expect(prompt).toContain('["Open one"]');
    expect(models.requests[0]!.tools).toEqual([{ name: "suggest" }]);
  });

  it("drops what it cannot place, repeats, or must not show", async () => {
    const { result } = suggest(
      suggestion({ labels: ["C7"] }),
      suggestion({ labels: ["checks"] }),
      suggestion({ labels: ["C1", "C2"] }),
      suggestion({ reply: "/merge" }),
      suggestion({ title: "ghp_" + "a1B2".repeat(9) }),
      suggestion({}),
    );
    // Only the first four are looked at, so a flood says nothing.
    expect(await result).toEqual([]);
    expect(await suggest(suggestion({}), suggestion({ title: "Again" })).result).toHaveLength(1);
    expect(await suggest().result).toEqual([]);
  });

  it("fails without a decision, so the activity is judged again later", async () => {
    await expect(ask([{ text: "All good." }]).result).rejects.toThrow(/No decision/);
    const models = new ScriptedModel(() => []);
    expect(
      await suggestForRequest(models.languageModel("m"), seen, [], [], {
        signal: AbortSignal.timeout(5000),
      }),
    ).toEqual([]);
    expect(models.requests).toEqual([]);
  });
});

describe("a chat about a request", () => {
  const seen = activity({ threads: [thread("t1", [note("1", "Rename this?")])] });
  const request = (changes: Partial<ChatRequest> = {}): ChatRequest => ({
    work: {
      repoId: crypto.randomUUID(),
      provider: "github",
      number: 42,
      url: seen.url,
      action: "reply",
      signals: ["thread:t1:1"],
      title: "Tell Sam why the name stays",
      reason: "Sam proposed a name.",
      reply: "It matches the API.",
    },
    activity: seen,
    ...changes,
  });

  it("brings the evidence and the suggestion, or says what is missing", () => {
    const text = requestContext(request());
    expect(text).toContain("Rename this?");
    expect(text).toContain('"todo":"Tell Sam why the name stays","why":"Sam proposed a name."');
    expect(text).toContain('"draftedReply":"It matches the API."');
    expect(requestContext(request({ activity: null }))).toContain("did not answer");
    const propose = vi.fn();
    expect(requestPolicy(request({ propose }), true)).toContain("Do not change code");
    const fix = request({ propose });
    fix.work = { ...fix.work, action: "fix" };
    expect(requestPolicy(fix, true)).toContain("smallest change that settles it");
    expect(requestPolicy(fix, false)).toContain("Explain the smallest change");
    // The change comes first, and a reply about it waits for it.
    expect(requestPolicy(fix, true)).toContain("Draft the replies that tell of it only after that");
    expect(requestPolicy(fix, true)).toContain("only once that change is on the request");
    // The app adds its text to the answer.
    expect(requestPolicy(fix, true)).toContain("never mentions a reply");
    expect(requestPolicy(request({ propose }), true)).toContain("one short sentence");
    expect(requestPolicy(fix, true)).not.toContain("one short sentence");
    expect(requestPolicy(request(), true)).toContain("cannot send replies here");
  });

  it("drafts a reply only to a comment it was shown, and only text that is safe to post", async () => {
    const propose = vi.fn(async () => {});
    const run = async (input: object, about = request({ propose })) => {
      const tool = replyTool({ ...about, propose });
      return (await tool.run(input as never, "call")).content;
    };
    expect(await run({ comment: "C2", about: "answer", body: "Hi" })).toContain("C1");
    expect(await run({ comment: "C1", about: "answer", body: "/approve" })).toContain(
      "slash command",
    );
    expect(await run({ comment: "C1", about: "answer", body: "Hi\u202e" })).toContain(
      "hidden characters",
    );
    expect(
      await run({ comment: "C1", about: "answer", body: "ghp_" + "a1B2".repeat(9) }),
    ).toContain("credentials");
    expect(propose).not.toHaveBeenCalled();
    // It cannot tell of a change that nobody there can see.
    expect(await run({ comment: "C1", about: "change", body: "Renamed." })).toContain(
      "Nothing drafted. The change is not on the request yet",
    );
    expect(propose).not.toHaveBeenCalled();
    expect(
      await run({ comment: " C1 ", about: "answer", body: " It matches the API. " }),
    ).toContain("adds the exact text to the end of your answer");
    expect(propose).toHaveBeenCalledExactlyOnceWith({
      thread: "t1",
      to: { author: "sam", body: "Rename this?", url: seen.threads[0]!.notes[0]!.url },
      body: "It matches the API.",
    });
    const pushed = request({ propose, pushed: true });
    expect(await run({ comment: "C1", about: "change", body: "Renamed." }, pushed)).toContain(
      "Drafted.",
    );
    expect(propose).toHaveBeenLastCalledWith(expect.objectContaining({ body: "Renamed." }));
    // Where no comment waits for one, the chat does not offer to draft any.
    expect(withReplies(request({ propose })).propose).toBe(propose);
    expect(withReplies(request({ propose, activity: null })).propose).toBeUndefined();
  });

  it("allows an emoji in a reply and refuses hidden text", () => {
    expect(requestReplyBodySchema.parse("Thanks 👩‍💻\n\n- one\n- src/api")).toContain("👩‍💻");
    expect(requestReplyBodySchema.safeParse("a\u200bb").success).toBe(false);
    expect(requestReplyBodySchema.safeParse("ok\n  /close").success).toBe(false);
    expect(requestReplyBodySchema.safeParse("   ").success).toBe(false);
  });
});

describe("a log excerpt", () => {
  it("keeps the command and what failed, and drops the rest", () => {
    const log = [
      "$ pnpm test",
      "all kinds of output",
      "\u001b[31mFAIL src/checkout/orders/very/long/path/orders.test.ts\u001b[0m",
      "Error: password=hunter2",
      "Error: expected 1",
      "x".repeat(2000) + " failed",
    ].join("\n");
    expect(logExcerpt(log, { files: true }).map((line) => line.text)).toEqual([
      "$ pnpm test",
      "FAIL src/checkout/orders/very/long/path/orders.test.ts",
      "Error: expected 1",
    ]);
    // Without that, a path as long as a key is left out like one.
    expect(logExcerpt(log)).toHaveLength(2);
    expect(logExcerpt(log, { hide: "expected" })).toEqual([]);
    expect(logExcerpt("Error: a\0")).toEqual([]);
  });

  it("can keep the end too, without what may be private", () => {
    const log = [
      "Error: early",
      "noise",
      "Diff in tests/a.rs:3:",
      "-  one",
      "API_KEY=1",
      "",
      "+  two,",
    ];
    const texts = (tail: number) =>
      logExcerpt(log.join("\n"), { files: true, tail }).map((line) => line.text);
    expect(texts(0)).toEqual(["Error: early"]);
    expect(texts(3)).toEqual(["Error: early", "Diff in tests/a.rs:3:", "-  one", "+  two,"]);
    expect(texts(99)).toHaveLength(5);
  });
});
