import Anthropic from "@anthropic-ai/sdk";
import type { ModelRequest } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  buildParams,
  createAnthropicModel,
  toMessageParams,
  toStrictSchema,
  type MessagesClient,
} from "../src/index";

type BetaMessage = Anthropic.Beta.BetaMessage;

function message(partial: Partial<BetaMessage>): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 90,
      cache_creation_input_tokens: 0,
    },
    ...partial,
  } as BetaMessage;
}

function fakeClient(responses: (BetaMessage | Error)[]) {
  const calls: { params: unknown; options: unknown }[] = [];
  const client: MessagesClient = {
    beta: {
      messages: {
        stream(params, options) {
          calls.push({ params, options });
          const next = responses.shift();
          return {
            finalMessage: async () => {
              if (!next) throw new Error("no more responses");
              if (next instanceof Error) throw next;
              return next;
            },
          };
        },
      },
    },
  };
  return { client, calls };
}

const request: ModelRequest = {
  model: "claude-opus-5-5",
  system: "You are a test.",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [
    {
      name: "bash",
      description: "run",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", minLength: 1 },
          timeout_seconds: {
            anyOf: [{ type: "integer", minimum: 1, maximum: 9 }, { type: "null" }],
          },
          // A property that happens to share a name with a keyword must survive.
          pattern: { type: "string" },
        },
        required: ["command", "timeout_seconds", "pattern"],
        additionalProperties: false,
      },
    },
  ],
  effort: "high",
};

describe("anthropic adapter", () => {
  it("builds a streaming request with strict tools, effort, caching and refusal fallback", () => {
    const params = buildParams(request, {
      refusalFallback: true,
      maxOutputTokens: 1000,
    }) as unknown as Record<string, unknown>;
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 1000,
      system: "You are a test.",
      cache_control: { type: "ephemeral" },
      output_config: { effort: "high" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    // Never forced tool choice, never an explicit thinking budget.
    expect(params).not.toHaveProperty("tool_choice");
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("temperature");
    const tool = (params.tools as Record<string, unknown>[])[0]!;
    expect(tool).toMatchObject({ name: "bash", strict: true, eager_input_streaming: true });
    expect(tool.input_schema).toEqual({
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_seconds: { anyOf: [{ type: "integer" }, { type: "null" }] },
        pattern: { type: "string" },
      },
      required: ["command", "timeout_seconds", "pattern"],
      additionalProperties: false,
    });
  });

  it("omits the fallback beta when disabled", () => {
    const params = buildParams(request, { refusalFallback: false, maxOutputTokens: 1000 });
    expect(params).not.toHaveProperty("betas");
    expect(params).not.toHaveProperty("fallbacks");
  });

  it("strips unsupported schema keywords at any depth", () => {
    expect(
      toStrictSchema({
        $schema: "x",
        type: "array",
        minItems: 1,
        items: { type: "string", maxLength: 3 },
      }),
    ).toEqual({ type: "array", items: { type: "string" } });
  });

  it("maps a response and replays the provider's own blocks verbatim", async () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig" };
    const text = { type: "text", text: "Running it.", citations: null };
    const toolUse = { type: "tool_use", id: "toolu_1", name: "bash", input: { command: "ls" } };
    const { client, calls } = fakeClient([
      message({
        content: [thinking, text, toolUse] as BetaMessage["content"],
        stop_reason: "tool_use",
      }),
    ]);
    const model = createAnthropicModel({ client });
    const response = await model.generate(request);

    expect(response.stopReason).toBe("tool_calls");
    expect(response.content.map((b) => b.type)).toEqual(["opaque", "text", "tool_call"]);
    expect(response.content[2]).toMatchObject({
      id: "toolu_1",
      name: "bash",
      input: { command: "ls" },
    });
    expect(response.usage).toEqual({ inputTokens: 100, outputTokens: 5, cachedInputTokens: 90 });
    expect(calls).toHaveLength(1);

    const replayed = toMessageParams([
      { role: "assistant", content: response.content },
      {
        role: "user",
        content: [{ type: "tool_result", toolCallId: "toolu_1", content: "a.txt", isError: true }],
      },
    ]);
    expect(replayed[0]!.content).toEqual([thinking, text, toolUse]);
    expect(replayed[1]!.content).toEqual([
      { type: "tool_result", tool_use_id: "toolu_1", content: "a.txt", is_error: true },
    ]);
  });

  it("drops another provider's private blocks and rebuilds neutral ones", () => {
    const params = toMessageParams([
      {
        role: "assistant",
        content: [
          { type: "opaque", provider: "gemini", data: { thought: true } },
          { type: "text", text: "plain" },
          {
            type: "tool_call",
            id: "c1",
            name: "bash",
            input: {},
            raw: { provider: "gemini", data: {} },
          },
        ],
      },
    ]);
    expect(params[0]!.content).toEqual([
      { type: "text", text: "plain" },
      { type: "tool_use", id: "c1", name: "bash", input: {} },
    ]);
  });

  it("reports refusal, max_tokens and unknown stop reasons to the loop", async () => {
    const { client } = fakeClient([
      message({ stop_reason: "refusal" }),
      message({ stop_reason: "max_tokens" }),
      message({ stop_reason: "pause_turn" }),
    ]);
    const model = createAnthropicModel({ client });
    expect((await model.generate(request)).stopReason).toBe("refusal");
    expect((await model.generate(request)).stopReason).toBe("max_tokens");
    expect((await model.generate(request)).stopReason).toBe("other");
  });

  it("re-issues a turn whose stream could not be parsed, but not an API error", async () => {
    const flaky = fakeClient([new Error("Unexpected end of JSON input"), message({})]);
    const response = await createAnthropicModel({ client: flaky.client }).generate(request);
    expect(response.stopReason).toBe("end");
    expect(flaky.calls).toHaveLength(2);

    const apiError = new Anthropic.APIError(401, undefined, "bad key", undefined);
    const failing = fakeClient([apiError, message({})]);
    await expect(createAnthropicModel({ client: failing.client }).generate(request)).rejects.toBe(
      apiError,
    );
    expect(failing.calls).toHaveLength(1);

    const broken = fakeClient([new Error("a"), new Error("b"), new Error("c"), message({})]);
    await expect(createAnthropicModel({ client: broken.client }).generate(request)).rejects.toThrow(
      "c",
    );
  });

  it("passes the abort signal through", async () => {
    const { client, calls } = fakeClient([message({})]);
    const controller = new AbortController();
    await createAnthropicModel({ client }).generate({ ...request, signal: controller.signal });
    expect(calls[0]!.options).toEqual({ signal: controller.signal });
  });
});
