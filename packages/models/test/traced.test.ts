import { setTracer, type SpanOptions, type SpanRecord } from "@af/core";
import { generateText, jsonSchema, streamText, tool, type ModelMessage } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModelRegistry } from "../src/models";
import { tracedModel } from "../src/traced";

type Recorded = Omit<SpanOptions, "input" | "output"> & {
  input: unknown;
  output: unknown;
  ended: number;
};
let spans: Recorded[] = [];
beforeEach(() => {
  spans = [];
  setTracer({
    start(options) {
      const span: Recorded = { ...options, input: options.input?.(), output: undefined, ended: 0 };
      spans.push(span);
      return {
        add({ facts, metrics, output, ...rest }: SpanRecord) {
          Object.assign(span, rest, output && { output: output() });
          span.facts = { ...span.facts, ...facts };
          span.metrics = { ...span.metrics, ...metrics };
        },
        within: (work) => work(),
        end: () => void span.ended++,
      };
    },
    amend: () => undefined,
  });
});
afterEach(() => setTracer(null));

const usage = {
  inputTokens: { total: 100, noCache: 20, cacheRead: 70, cacheWrite: 10 },
  outputTokens: { total: 9, text: 5, reasoning: 4 },
};
const finish = (unified: "stop" | "tool-calls") => ({
  type: "finish" as const,
  usage,
  finishReason: { unified, raw: undefined },
});
const lookUp = {
  look_up: tool({ inputSchema: jsonSchema<{ id: number }>({ type: "object" }) }),
};
const messages: ModelMessage[] = [
  {
    role: "user",
    content: [
      { type: "text", text: "What is this?" },
      { type: "file", data: "iVBORw0KGgo=", mediaType: "image/png" },
    ],
  },
  {
    role: "assistant",
    content: [
      { type: "reasoning", text: "Private thoughts" },
      { type: "tool-call", toolCallId: "c1", toolName: "look_up", input: { id: 1 } },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "c1",
        toolName: "look_up",
        output: { type: "text", value: "A square" },
      },
    ],
  },
];

describe("a traced model", () => {
  it("records what it was asked, what it said and what that took", async () => {
    const model = tracedModel(
      new MockLanguageModelV4({
        provider: "test",
        modelId: "asked",
        doStream: async () => ({
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "response-metadata", modelId: "served" },
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: "One " },
            { type: "text-delta", id: "1", delta: "moment" },
            { type: "text-end", id: "1" },
            { type: "tool-call", toolCallId: "c2", toolName: "look_up", input: '{"id":2}' },
            finish("tool-calls"),
          ]),
        }),
      }),
    );
    const result = streamText({
      model,
      instructions: "Be brief.",
      messages,
      tools: lookUp,
      reasoning: "low",
      maxOutputTokens: 50,
    });
    expect(await result.text).toBe("One moment");
    expect(spans).toEqual([
      {
        name: "asked",
        type: "llm",
        ended: 1,
        input: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "What is this?\n[image/png]" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "c1", type: "function", function: { name: "look_up", arguments: '{"id":1}' } },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: "A square" },
        ],
        output: [
          {
            index: 0,
            finish_reason: "tool-calls",
            message: {
              role: "assistant",
              content: "One moment",
              tool_calls: [
                {
                  id: "c2",
                  type: "function",
                  function: { name: "look_up", arguments: '{"id":2}' },
                },
              ],
            },
          },
        ],
        facts: {
          model: "served",
          asked: "asked",
          provider: "test",
          effort: "low",
          max_tokens: 50,
          messages: 4,
          tools: 1,
          streamed: true,
          finish_reason: "tool-calls",
        },
        metrics: {
          prompt_tokens: 100,
          prompt_cached_tokens: 70,
          prompt_cache_creation_tokens: 10,
          completion_tokens: 9,
          completion_reasoning_tokens: 4,
          tokens: 109,
          time_to_first_token: expect.any(Number) as number,
        },
      },
    ]);
  });

  it("records an answer that comes at once", async () => {
    const model = tracedModel(
      new MockLanguageModelV4({
        doGenerate: async () => ({
          content: [
            { type: "text", text: "A title" },
            { type: "tool-call", toolCallId: "c", toolName: "look_up", input: "{}" },
          ],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        }),
      }),
    );
    await generateText({ model, prompt: "Name it", tools: lookUp });
    expect(spans).toMatchObject([
      {
        input: [{ role: "user", content: "Name it" }],
        output: [{ message: { content: "A title", tool_calls: [{ id: "c" }] } }],
        facts: { streamed: false },
        metrics: { tokens: 109 },
        ended: 1,
      },
    ]);
    expect(spans[0]!.facts).not.toHaveProperty("asked");
    expect(spans[0]!.metrics).not.toHaveProperty("time_to_first_token");
  });

  it("leaves out the oldest messages of a long chat, and keeps its instructions", async () => {
    const model = tracedModel(
      new MockLanguageModelV4({
        doStream: async () => ({ stream: convertArrayToReadableStream([finish("stop")]) }),
      }),
    );
    const long = (index: number) => ({
      role: "user" as const,
      content: index + "x".repeat(40_000),
    });
    const result = streamText({
      model,
      instructions: "Rules",
      messages: [1, 2, 3, 4, 5].map(long),
    });
    await result.consumeStream();
    const input = spans[0]!.input as { role: string; content: string }[];
    expect(input.map(({ content }) => content.slice(0, 20))).toEqual([
      "Rules",
      "[2 earlier messages]",
      "3" + "x".repeat(19),
      "4" + "x".repeat(19),
      "5" + "x".repeat(19),
    ]);
  });

  it("says in a fixed code why a request failed, for every try", async () => {
    const refused = () =>
      Response.json(
        { type: "error", error: { type: "error", message: "Your prompt: secret plans" } },
        { status: 529 },
      );
    const registry = createModelRegistry(
      { AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test", GOOGLE_VERTEX_LOCATION: "x" },
      { fetch: async () => refused() },
    );
    const ask = { prompt: "Hello", maxRetries: 0, onError: () => {} };
    await streamText({ ...ask, model: registry.languageModel("claude") }).consumeStream();
    await expect(
      generateText({ ...ask, model: registry.languageModel("claude") }),
    ).rejects.toThrow();
    expect(spans).toMatchObject([
      { name: "claude", error: "busy", ended: 1 },
      { name: "claude", error: "busy", ended: 1 },
    ]);
    expect(JSON.stringify(spans)).not.toContain("secret plans");
  });

  it("records a request that breaks off or that nobody waits for any longer", async () => {
    const broken = tracedModel(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: convertArrayToReadableStream([
            { type: "error", error: new Error("The line went dead: secret plans") },
          ]),
        }),
      }),
    );
    await streamText({ model: broken, prompt: "Hello", onError: () => {} }).consumeStream();
    const stop = new AbortController();
    const slow = tracedModel(
      new MockLanguageModelV4({
        doStream: async ({ abortSignal }) => ({
          stream: new ReadableStream({
            start(controller) {
              abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason));
            },
          }),
        }),
      }),
    );
    const waiting = streamText({
      model: slow,
      prompt: "Hello",
      abortSignal: stop.signal,
      onError: () => {},
    }).consumeStream();
    setTimeout(() => stop.abort(), 20);
    await waiting;
    await expect
      .poll(() => spans.map(({ error, ended }) => [error, ended]))
      .toEqual([
        ["unreachable", 1],
        ["aborted", 1],
      ]);
  });

  it("is the provider's own where nothing records", async () => {
    const recording = tracedModel(new MockLanguageModelV4());
    setTracer(null);
    const registry = createModelRegistry(
      { AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test", GOOGLE_VERTEX_LOCATION: "x" },
      { fetch: async () => new Response(null, { status: 500 }) },
    );
    const model = registry.languageModel("claude");
    const start = vi.fn(() => ({ add() {}, within: <T>(work: () => T) => work(), end() {} }));
    setTracer({ start, amend: () => undefined });
    await expect(generateText({ model, prompt: "Hello", maxRetries: 0 })).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    await expect(
      generateText({ model: recording, prompt: "Hello", maxRetries: 0 }),
    ).rejects.toThrow();
    expect(start).toHaveBeenCalledTimes(1);
  });
});
