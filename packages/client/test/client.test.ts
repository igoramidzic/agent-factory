import { afterEach, describe, expect, it } from "vitest";
import { ApiError, createClient } from "../src";
import { repoQuestion } from "./fixtures";
import { event, json, sse, startServer, task, writeEvent, type FakeServer } from "./helpers";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ID = "11111111-1111-1111-1111-111111111111";

describe("requests", () => {
  it.each(["clarification", "future_question"])(
    "keeps a task readable when the server asks a %s question",
    async (kind) => {
      const pendingInput = { ...repoQuestion, kind };
      const response = task({ status: "awaiting_input", pendingInput });
      server = await startServer((_req, res) => json(res, 200, response));
      const client = createClient({ baseUrl: server.url, token: "t" });
      await expect(client.getTask(ID)).resolves.toMatchObject({ pendingInput });
    },
  );

  it.each(["", "   ", null, 42])("rejects malformed input kind %j", async (kind) => {
    const response = task({ pendingInput: { ...repoQuestion, kind } });
    server = await startServer((_req, res) => json(res, 200, response));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(client.getTask(ID)).rejects.toThrow("pendingInput.kind");
  });

  it("sends the bearer token, JSON body, and query parameters", async () => {
    server = await startServer((req, res) => {
      if (req.method === "POST") return json(res, 201, task());
      json(res, 200, { tasks: [task()] });
    });
    const client = createClient({ baseUrl: `${server.url}/`, token: "secret" });

    await client.createTask({ prompt: "do it", repo: "ledger", tla: "PAY" });
    await client.listTasks({ status: ["running", "queued"], limit: 5, before: "abc" });

    const [post, get] = server.requests;
    expect(post?.path).toBe("/v1/tasks");
    expect(post?.headers.authorization).toBe("Bearer secret");
    expect(post?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(post?.body ?? "")).toEqual({ prompt: "do it", repo: "ledger", tla: "PAY" });
    expect(get?.path).toBe("/v1/tasks?status=running%2Cqueued&limit=5&before=abc");
  });

  it("omits undefined query values and passes event paging", async () => {
    server = await startServer((_req, res) => json(res, 200, { events: [] }));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await client.listEvents(ID, { after: 7 });
    expect(server.requests[0]?.path).toBe(`/v1/tasks/${ID}/events?after=7`);
  });

  it("accepts self-hosted GitLab suggestion links and rejects non-HTTP protocols", async () => {
    const suggestion = {
      repoId: ID,
      project: "pay/ledger",
      number: 2,
      title: "Retry card payments",
      url: "http://127.0.0.1:8080/pay/ledger/-/merge_requests/2#note_7",
      author: "sam",
      noteId: 7,
      excerpt: "Please cap retries at two.",
      count: 1,
      followUpId: null,
    };
    const response = { suggestions: [suggestion] };
    server = await startServer((_req, res) => json(res, 200, response));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(client.listSuggestions()).resolves.toEqual(response);
    suggestion.url = "https://gitlab/pay/ledger/-/merge_requests/2#note_7";
    await expect(client.listSuggestions()).resolves.toEqual(response);
    suggestion.url = "file:///pay/ledger";
    await expect(client.listSuggestions()).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("suggestionThreads", () => {
  it("asks for one suggestion's discussions by its identifiers", async () => {
    const response = {
      threads: [
        {
          id: "a",
          path: "src/retry.ts",
          line: 12,
          notes: [{ id: 7, author: "sam", body: "Cap retries at two." }],
        },
      ],
    };
    server = await startServer((_req, res) => json(res, 200, response));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(
      client.suggestionThreads({ repoId: "gitlab:pay/ledger", number: 2, noteId: 7 }),
    ).resolves.toEqual(response);
    expect(server.requests[0]?.path).toBe(
      "/v1/suggestions/threads?repoId=gitlab%3Apay%2Fledger&number=2&noteId=7",
    );
  });
});

describe("sendMessage", () => {
  it("POSTs the text to the messages route and parses the task", async () => {
    server = await startServer((_req, res) => json(res, 200, task({ status: "queued", turns: 2 })));
    const client = createClient({ baseUrl: server.url, token: "t" });
    const updated = await client.sendMessage(ID, { text: "also add a test" });
    expect(server.requests[0]?.method).toBe("POST");
    expect(server.requests[0]?.path).toBe(`/v1/tasks/${ID}/messages`);
    expect(JSON.parse(server.requests[0]?.body ?? "")).toEqual({ text: "also add a test" });
    expect(updated).toMatchObject({ status: "queued", turns: 2 });
  });

  it("surfaces a 409 as ApiError", async () => {
    server = await startServer((_req, res) =>
      json(res, 409, { error: { code: "conflict", message: "Task is running." } }),
    );
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(client.sendMessage(ID, { text: "x" })).rejects.toMatchObject({ status: 409 });
  });

  it("passes pr through createTask", async () => {
    server = await startServer((_req, res) => json(res, 201, task()));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await client.createTask({ prompt: "fix", repo: "PAY/ledger", pr: 42 });
    expect(JSON.parse(server.requests[0]?.body ?? "")).toEqual({
      prompt: "fix",
      repo: "PAY/ledger",
      pr: 42,
    });
  });
});

describe("errors", () => {
  it("maps the server's ErrorResponse to ApiError", async () => {
    server = await startServer((_req, res) =>
      json(res, 404, { error: { code: "not_found", message: "No such task." } }),
    );
    const client = createClient({ baseUrl: server.url, token: "t" });
    const error = await client.getTask(ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: "not_found", message: "No such task." });
  });

  it("falls back to a generic error for non-JSON failures", async () => {
    server = await startServer((_req, res) => {
      res.writeHead(502);
      res.end("<html>Bad gateway</html>");
    });
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(client.me()).rejects.toMatchObject({ status: 502, code: "http_error" });
  });

  it("maps network failures to status 0 naming the base URL", async () => {
    const client = createClient({ baseUrl: "http://127.0.0.1:1", token: "t" });
    const error = await client.me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "network_error" });
    expect((error as ApiError).message).toContain("http://127.0.0.1:1");
  });

  it("rejects responses that do not match the schema", async () => {
    server = await startServer((_req, res) => json(res, 200, { user: { id: 1 } }));
    const client = createClient({ baseUrl: server.url, token: "t" });
    await expect(client.me()).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("streamEvents", () => {
  const tuning = { initialDelayMs: 5, maxDelayMs: 20 };

  it("starts a new snapshot on task stream reconnect and stops on abort", async () => {
    let connections = 0;
    server = await startServer((_req, res) => {
      connections++;
      sse(res);
      res.write('data: {"kind":"sync"}\n\n');
      if (connections === 1) res.end();
      else res.write(`data: ${JSON.stringify({ kind: "upsert", task: task() })}\n\n`);
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const controller = new AbortController();
    const seen = [];
    for await (const update of client.streamTaskUpdates(controller.signal)) {
      seen.push(update.kind);
      if (update.kind === "upsert") controller.abort();
    }
    expect(seen).toEqual(["sync", "sync", "upsert"]);
    expect(server.requests.map((r) => r.path)).toEqual(["/v1/tasks/stream", "/v1/tasks/stream"]);
    expect(server.requests[1]?.headers.authorization).toBe("Bearer t");
  });

  it("parses SSE messages, including ones split across chunks", async () => {
    server = await startServer((_req, res) => {
      sse(res);
      const text = `id: 1\nevent: step.started\ndata: ${JSON.stringify(event(1, "step.started", { step: "a" }))}\n\n`;
      res.write(text.slice(0, 20));
      setTimeout(() => {
        res.write(text.slice(20));
        writeEvent(res, event(2, "step.finished"));
      }, 10);
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const abort = new AbortController();
    const seen: number[] = [];
    for await (const e of client.streamEvents(ID, { signal: abort.signal })) {
      seen.push(e.seq);
      if (seen.length === 2) abort.abort();
    }
    expect(seen).toEqual([1, 2]);
  });

  it("reconnects from the last seen seq after the server drops the connection", async () => {
    let connections = 0;
    server = await startServer((_req, res) => {
      connections += 1;
      sse(res);
      if (connections === 1) {
        writeEvent(res, event(1, "step.started"));
        writeEvent(res, event(2, "agent.message"));
        setTimeout(() => res.destroy(), 20);
      } else {
        // Replays seq 2 to prove duplicates are dropped.
        writeEvent(res, event(2, "agent.message"));
        writeEvent(res, event(3, "step.finished"));
      }
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const abort = new AbortController();
    const seen: number[] = [];
    for await (const e of client.streamEvents(ID, { signal: abort.signal })) {
      seen.push(e.seq);
      if (e.seq === 3) abort.abort();
    }
    expect(seen).toEqual([1, 2, 3]);
    expect(server.requests[1]?.path).toContain("after=2");
  });

  it("retries 5xx but throws on 401", async () => {
    let calls = 0;
    server = await startServer((_req, res) => {
      calls += 1;
      if (calls === 1) return json(res, 503, { error: { code: "unavailable", message: "later" } });
      json(res, 401, { error: { code: "unauthorized", message: "Bad token." } });
    });
    const client = createClient({ baseUrl: server.url, token: "t", stream: tuning });
    const iterate = async () => {
      for await (const _ of client.streamEvents(ID)) {
        // no events expected
      }
    };
    await expect(iterate()).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(2);
  });

  it("ends quietly when aborted before connecting", async () => {
    const client = createClient({ baseUrl: "http://127.0.0.1:1", token: "t" });
    const abort = new AbortController();
    abort.abort();
    const seen: unknown[] = [];
    for await (const e of client.streamEvents(ID, { signal: abort.signal })) seen.push(e);
    expect(seen).toEqual([]);
  });
});
