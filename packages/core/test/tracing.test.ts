import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AgentError,
  amendSpan,
  failureCode,
  isTracing,
  RepositoryError,
  setTracer,
  startSpan,
  StoreError,
  traced,
  type SpanOptions,
  type SpanRecord,
} from "../src/index";
import { ScriptedModel } from "../src/testing/index";
import type { AgentTool } from "../src/agent/loop";
import { declareTool } from "../src/agent/pi/tools";
import { dictationCleanUp } from "../src/pipeline/dictation";

afterEach(() => setTracer(null));

function recording() {
  const spans: (SpanOptions & { said: unknown[]; ended: number })[] = [];
  setTracer({
    start(options) {
      const span = { ...options, said: [] as unknown[], ended: 0 };
      spans.push(span);
      return {
        add({ input, output, ...record }: SpanRecord) {
          Object.assign(span, record);
          for (const words of [input, output]) if (words) span.said.push(words());
        },
        within: (work) => work(),
        end: () => void span.ended++,
      };
    },
    amend: () => undefined,
  });
  return spans;
}

describe("the tracing port", () => {
  it("does nothing without a tracer, not even ask for words", async () => {
    const words = () => {
      throw new Error("asked");
    };
    expect(isTracing()).toBe(false);
    const span = startSpan({ name: "a", input: words });
    span.add({ output: words });
    span.end();
    amendSpan({ name: "a", input: words });
    expect(await traced({ name: "a", input: words }, async () => 7)).toBe(7);
  });

  it("ends a span however its work ends, and passes on what went wrong", async () => {
    const spans = recording();
    expect(isTracing()).toBe(true);
    const failures: [unknown, string][] = [
      [new AgentError("no_result", "Your prompt: x"), "no_result"],
      [new DOMException("Stop", "AbortError"), "aborted"],
      [new DOMException("Late", "TimeoutError"), "timeout"],
      [new Error("password=hunter2"), "unknown"],
      ["text", "unknown"],
    ];
    for (const [error] of failures)
      await expect(traced({ name: "a" }, () => Promise.reject(error as Error))).rejects.toBe(error);
    expect(spans.map(({ error, ended }) => [error, ended])).toEqual(
      failures.map(([, code]) => [code, 1]),
    );
  });

  it("names a failure by a fixed code, never by its words", () => {
    expect(failureCode(new StoreError("not_found", "Nobody's chat"))).toBe("store_not_found");
    expect(failureCode(new RepositoryError("blocked"))).toBe("repository_blocked");
    expect(failureCode(undefined)).toBe("unknown");
  });
});

describe("what the core records", () => {
  it("has a span for each call of a tool, found again by the ID of the call", async () => {
    const spans = recording();
    const schema = z.object({ id: z.number() });
    const lookUp: AgentTool<z.infer<typeof schema>> = {
      name: "look_up",
      description: "Looks up",
      schema,
      async run({ id }) {
        if (id > 2) throw new Error("The database said: secret");
        return { content: "Found " + id, ...(id > 1 && { isError: true }) };
      },
    };
    const tool = declareTool({}, lookUp);
    await tool.execute("a", { id: 1 });
    await tool.execute("b", { id: 2 });
    await expect(tool.execute("c", { id: 3 })).rejects.toThrow();
    expect(spans).toMatchObject([
      { name: "look_up", type: "tool", key: "a", said: ["Found 1"], ended: 1 },
      { key: "b", error: "tool_error", ended: 1 },
      { key: "c", error: "unknown", said: [], ended: 1 },
    ]);
    expect(spans[0]!.input!()).toEqual({ id: 1 });
    expect(spans[0]!.error).toBeUndefined();
  });

  it("keeps what someone dictated to itself", async () => {
    const spans = recording();
    const models = new ScriptedModel(() => []);
    await dictationCleanUp(models.languageModel("m"))(
      "uh fix the login",
      new AbortController().signal,
    ).catch(() => undefined);
    expect(spans).toMatchObject([{ name: "Clean up dictation", private: true, ended: 1 }]);
  });
});
