import {
  amendSpan,
  isTracing,
  setTracer,
  startSpan,
  traced,
  type Env,
  type SpanOptions,
} from "@af/core";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTracing, type Tracing } from "../src/index";
import { fakeBraintrust, type FakeBraintrust } from "../src/testing";

const KEY = "bt-secret-key";
let braintrust: FakeBraintrust;
let tracing: Tracing | undefined;
const log = vi.fn<Parameters<typeof startTracing>[2]>();

beforeEach(async () => {
  log.mockClear();
  braintrust = await fakeBraintrust();
});
afterEach(async () => {
  await tracing?.stop(0);
  tracing = undefined;
  setTracer(null);
  await braintrust.close();
});

function start(settings: Partial<Env> = {}, service = "chats") {
  tracing = startTracing(
    {
      AF_BRAINTRUST_PROJECT: "factory",
      AF_BRAINTRUST_CONTENT: false,
      BRAINTRUST_API_KEY: KEY,
      BRAINTRUST_API_URL: braintrust.url + "/",
      BRAINTRUST_ORG_NAME: undefined,
      ...settings,
    },
    service,
    log,
  );
  return tracing;
}
const row = (name: string) =>
  braintrust.rows().find(({ span_attributes }) => span_attributes.name === name)!;
/** One piece of work that ends at once, whose rows are then there. */
async function recorded(options: Partial<SpanOptions>, settings?: Partial<Env>) {
  const service = start(settings);
  startSpan({ name: "work", ...options }).end();
  await service.stop();
  return row("work");
}

describe("settings", () => {
  it("records nothing without a project, even with a key", async () => {
    const service = start({ AF_BRAINTRUST_PROJECT: undefined });
    expect(isTracing()).toBe(false);
    service.check();
    await expect(traced({ name: "work" }, () => Promise.resolve(1))).resolves.toBe(1);
    await service.stop();
    expect(braintrust.requests).toEqual([]);
  });

  it("needs a key", () => {
    expect(() => start({ BRAINTRUST_API_KEY: undefined })).toThrow("BRAINTRUST_API_KEY");
    expect(isTracing()).toBe(false);
  });

  it("tells the operator that it works, and names the organization of the project", async () => {
    start({ BRAINTRUST_ORG_NAME: "acme" }).check();
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(
        "info",
        { project: "factory" },
        "Recording traces in Braintrust",
      ),
    );
    expect(braintrust.requests).toEqual([
      { path: "project", key: "Bearer " + KEY, body: { name: "factory", org_name: "acme" } },
    ]);
  });
});

describe("a trace", () => {
  it("holds the work within work, under what it belongs to", async () => {
    const service = start();
    await traced(
      { name: "turn", type: "task", trace: "chat:1", facts: { chat: "1", gone: undefined } },
      () =>
        traced({ name: "tool", type: "tool", key: "call-1" }, async (span) => {
          await Promise.resolve();
          startSpan({ name: "model", type: "llm", metrics: { tokens: 5 } }).end();
          span.add({ facts: { found: 2 }, scores: { Right: 1.5 } });
        }),
    );
    await service.stop();
    const [turn, tool, model] = [row("turn"), row("tool"), row("model")];
    expect(braintrust.rows()).toHaveLength(3);
    expect(turn).toMatchObject({
      id: turn.root_span_id,
      span_id: turn.root_span_id,
      metadata: { service: "chats", chat: "1" },
      span_attributes: { name: "turn", type: "task" },
      error: null,
    });
    expect(turn.span_parents).toBeUndefined();
    expect(Object.keys(turn.metadata)).not.toContain("gone");
    expect(turn.metrics!.end).toBeGreaterThanOrEqual(turn.metrics!.start!);
    expect(tool).toMatchObject({
      root_span_id: turn.span_id,
      span_parents: [turn.span_id],
      metadata: { found: 2 },
      scores: { Right: 1 },
    });
    expect(model).toMatchObject({
      root_span_id: turn.span_id,
      span_parents: [tool.span_id],
      metrics: { tokens: 5 },
    });
  });

  it("goes on in another process, and takes what came of a call that was handed over", async () => {
    const began = Date.now() - 60_000;
    const turn = { name: "turn", trace: "chat:1", startedAt: began };
    const first = start();
    const span = startSpan({ ...turn, facts: { outcome: "waiting", intent: "edit" } });
    span.within(() => startSpan({ name: "run_command", key: "call-1" }).end());
    span.end();
    await first.stop();
    const again = start();
    const rest = startSpan(turn);
    rest.within(() =>
      amendSpan({ name: "run_command", key: "call-1", endedAt: began + 9000, error: "failed" }),
    );
    rest.add({ facts: { outcome: "answered" } });
    rest.end();
    await again.stop();

    expect(braintrust.rows()).toHaveLength(2);
    expect(row("turn")).toMatchObject({
      metadata: { outcome: "answered", intent: "edit" },
      metrics: { start: began / 1000 },
    });
    expect(row("run_command")).toMatchObject({
      span_parents: [row("turn").span_id],
      metrics: { end: (began + 9000) / 1000 },
      error: "failed",
    });
  });

  it("takes a score later, and gives it up again", async () => {
    const service = start();
    startSpan({ name: "turn", trace: "chat:1" }).end();
    amendSpan({ name: "turn", trace: "chat:1", scores: { Rating: 1 } });
    await service.stop();
    expect(row("turn").scores).toEqual({ Rating: 1 });
    const later = start();
    amendSpan({ name: "turn", trace: "chat:1", scores: { Rating: null } });
    await later.stop();
    expect(braintrust.rows()).toHaveLength(1);
    expect(row("turn").scores).toEqual({ Rating: null });
  });

  it("says how work failed in fixed codes, and lets the error through", async () => {
    const service = start();
    const failing = (error: Error, name: string) =>
      expect(traced({ name }, () => Promise.reject(error))).rejects.toBe(error);
    await failing(new Error("The prompt was: secret plans"), "unknown");
    await failing(new DOMException("", "TimeoutError"), "timeout");
    await failing(new DOMException("", "AbortError"), "aborted");
    await service.stop();
    for (const code of ["unknown", "timeout", "aborted"]) expect(row(code).error).toBe(code);
    expect(JSON.stringify(braintrust.requests)).not.toContain("secret plans");
  });

  it("changes no more once it has ended", async () => {
    const service = start();
    const span = startSpan({ name: "work" });
    span.end();
    span.add({ error: "late" });
    span.end();
    await service.stop();
    expect(row("work").error).toBeNull();
  });

  it("puts the trials of an experiment into one of its own", async () => {
    const service = start();
    await traced(
      { name: "case-1", trace: "trial:1", experiment: { name: "Models: a", case: "case-1" } },
      () => traced({ name: "model" }, () => Promise.resolve()),
    );
    await service.stop();
    expect(braintrust.rows()).toEqual([]);
    expect(braintrust.experiments()).toEqual(["Models: a"]);
    expect(braintrust.rows("Models: a")).toMatchObject([
      { span_attributes: { name: "case-1" }, input: { case: "case-1" } },
      { span_attributes: { name: "model" } },
    ]);
  });
});

describe("what people, models and files say", () => {
  const words = { input: () => "the plan", output: () => ["done"], expected: () => "well" };

  it("stays here unless the deployment sends it", async () => {
    const input = vi.fn(() => "the plan");
    expect(await recorded({ ...words, input })).not.toHaveProperty("input");
    expect(input).not.toHaveBeenCalled();
    expect(JSON.stringify(braintrust.requests)).not.toMatch(/the plan|done|well/);
  });

  it("is sent when it does", async () => {
    expect(await recorded(words, { AF_BRAINTRUST_CONTENT: true })).toMatchObject({
      input: "the plan",
      output: ["done"],
      expected: "well",
    });
  });

  it("stays here for private work, and for all within it", async () => {
    const service = start({ AF_BRAINTRUST_CONTENT: true });
    await traced({ name: "memories", private: true, ...words }, async () => {
      await Promise.resolve();
      startSpan({ name: "model", ...words }).end();
    });
    await service.stop();
    expect(braintrust.rows()).toHaveLength(2);
    expect(JSON.stringify(braintrust.requests)).not.toMatch(/the plan|done|well/);
  });

  it("goes without lines that may hold a credential", async () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabcdef\n-----END RSA PRIVATE KEY-----";
    const { input } = await recorded(
      {
        input: () => ({
          file: `port=80\npassword = "hunter22222"\nhost=a`,
          nested: [{ password: "hunter22222", kept: "yes", many: 3, none: null }],
          key: `before\n${pem}\nafter`,
          cut: "-----BEGIN PRIVATE KEY-----\nMIIEow",
        }),
      },
      { AF_BRAINTRUST_CONTENT: true },
    );
    const sent = JSON.stringify(input);
    expect(sent).not.toMatch(/hunter|MIIE|abcdef/);
    expect(input).toMatchObject({
      file: expect.stringMatching(/^port=80\n\[left out.*\]\nhost=a$/) as string,
      nested: [{ kept: "yes", many: 3, none: null }],
      key: expect.stringMatching(/^before\n\[left out.*\]\nafter$/) as string,
    });
  });

  it("is cut when it is very long", async () => {
    const { input, output } = await recorded(
      {
        input: () => "a".repeat(20_000) + "🙂".repeat(20_000) + "z",
        output: () => Array.from({ length: 50 }, () => "b".repeat(19_000)),
      },
      { AF_BRAINTRUST_CONTENT: true },
    );
    expect((input as string).length).toBeLessThan(20_100);
    expect(input).toMatch(/^a+\n\[40001 characters left out\]\n.*z$/su);
    expect(input).not.toMatch(/\p{Cs}/u);
    // As text, because half of a structure is none.
    expect(output).toMatch(/^\["b+/);
    expect((output as string).length).toBeLessThan(400_100);
  });
});

describe("when something is wrong with Braintrust", () => {
  const work = (name: string) => traced({ name }, () => Promise.resolve(name));

  it("tries again, and waits as long as it is told", async () => {
    const service = start();
    let calls = 0;
    braintrust.refuse = (path) =>
      path !== "project" && calls++ === 0 ? { status: 429, retryAfter: 1 } : undefined;
    await work("work");
    const began = Date.now();
    await service.stop();
    expect(Date.now() - began).toBeGreaterThanOrEqual(950);
    expect(row("work")).toBeDefined();
    expect(log).not.toHaveBeenCalled();
  });

  it("says once that the key is refused, without its words, and leaves it alone", async () => {
    const service = start();
    braintrust.refuse = () => {
      // Waits already when the answer to the first comes.
      if (braintrust.requests.length === 2) void work("meanwhile");
      return { status: 401 };
    };
    service.check();
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    await work("first");
    await vi.waitFor(() => expect(braintrust.requests).toHaveLength(2), 3000);
    await expect(work("second")).resolves.toBe("second");
    await service.stop();
    expect(braintrust.requests).toHaveLength(2);
    expect(log.mock.calls).toEqual([
      ["warn", { status: 401, lost: 0 }, expect.stringContaining("BRAINTRUST_API_KEY")],
    ]);
  });

  it("drops what it does not accept", async () => {
    braintrust.refuse = (path) => (path.endsWith("/insert") ? { status: 400 } : undefined);
    const service = start();
    await work("work");
    await service.stop();
    expect(braintrust.requests.map(({ path }) => path)).toEqual([
      "project",
      "project_logs/logs/insert",
    ]);
    expect(log).toHaveBeenCalledWith(
      "warn",
      { status: 400, lost: 1 },
      "Could not record traces in Braintrust",
    );
  });

  it("ends in time when no answer comes", async () => {
    braintrust.refuse = () => null;
    const service = start();
    await work("work");
    const began = Date.now();
    await service.stop(200);
    expect(Date.now() - began).toBeLessThan(1500);
    expect(isTracing()).toBe(false);
    await expect(work("after")).resolves.toBe("after");
  });

  it("goes on with the work when a span cannot be recorded", async () => {
    const service = start({ AF_BRAINTRUST_CONTENT: true });
    const broken = () => {
      throw new RangeError("secret plans");
    };
    await traced({ name: "work", input: broken }, (span) => {
      span.add({ output: broken });
      return Promise.resolve();
    });
    await service.stop();
    expect(log.mock.calls).toEqual([
      ["warn", { error: "RangeError" }, "A trace could not be recorded"],
    ]);
  });

  it("holds only so much, and sends it in pieces", async () => {
    let open = false;
    braintrust.refuse = () => (open ? undefined : { status: 503 });
    const service = start({ AF_BRAINTRUST_CONTENT: true });
    const text = Array.from({ length: 19 }, () => "b".repeat(20_000));
    for (let index = 0; index < 100; index++) startSpan({ name: "work", input: () => text }).end();
    await sleep(0);
    open = true;
    await service.stop(20_000);
    // What is left of the others is small: that there was such work, and how long it took.
    expect(braintrust.rows()).toHaveLength(100);
    const whole = braintrust.rows().filter(({ input }) => input).length;
    expect(whole).toBeGreaterThan(70);
    expect(whole).toBeLessThan(90);
    const sizes = braintrust.requests.map(({ body }) => JSON.stringify(body).length);
    expect(Math.max(...sizes)).toBeLessThan(2_500_000);
    expect(log).toHaveBeenCalledWith("warn", { lost: 1 }, "Could not record traces in Braintrust");
    // It moves some 40 MB, which takes a busy machine more than the usual time.
  }, 30_000);
});
