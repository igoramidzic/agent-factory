/**
 * The model registry, and what actually goes over the wire when a chat runs on it.
 * The HTTP client is replaced; nothing leaves the process.
 */

import { loadEnv, runConversation, type LanguageModel } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { createModelRegistry, parseModelName } from "../src/models";

// Keep Vertex request serialization real without looking up local Google credentials.
vi.mock(import("@ai-sdk/google-vertex/anthropic"), async (load) => {
  const sdk = await load();
  return {
    ...sdk,
    createVertexAnthropic: (options) =>
      sdk.createVertexAnthropic({ ...options, generateAuthToken: async () => "test-token" }),
  };
});

type Step = { tool: string; input: object } | { text: string };
const steps: Step[] = [
  { tool: "message_parent", input: { message: "Which port?", question: true } },
  { text: "Waiting for the port." },
];

/** One Gemini step, as the API streams it. */
function geminiStep(step: Step): Response {
  const part =
    "tool" in step
      ? { functionCall: { name: step.tool, args: step.input }, thoughtSignature: "c2ln" }
      : step;
  const chunk = {
    candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP" }],
    usageMetadata: {
      promptTokenCount: 100,
      cachedContentTokenCount: 40,
      candidatesTokenCount: 7,
      totalTokenCount: 107,
    },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** One Anthropic step. */
function anthropicStep(step: Step): Response {
  const [block, delta] =
    "tool" in step
      ? [
          { type: "tool_use", id: "toolu_1", name: step.tool, input: {} },
          { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
        ]
      : [
          { type: "text", text: "" },
          { type: "text_delta", text: step.text },
        ];
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool" in step ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 7 },
    },
    { type: "message_stop" },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** An HTTP client that plays the steps and keeps each request. */
function provider(respond: (step: Step) => Response, plan = steps) {
  const requests: Request[] = [];
  const left = [...plan];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init));
    const step = left.shift();
    return step ? respond(step) : new Response("no more steps", { status: 500 });
  };
  const bodies = () =>
    Promise.all(requests.map(async (r) => (await r.clone().json()) as Record<string, unknown>));
  return { fetch, requests, bodies };
}

/** A sub-agent's chat without a repository: one tool that acts and one that only reads. */
const chat = (model: LanguageModel, effort: "medium" | "high") =>
  runConversation({
    model,
    effort,
    history: null,
    prompt: "Do the task.",
    signal: new AbortController().signal,
    onText: async () => {},
    parentAgent: { send: async () => true },
    web: async () => "",
  });

describe("model registry", () => {
  it("reads provider:model names, with the default provider for bare names", () => {
    expect(parseModelName("gemini-3-pro", "vertex")).toEqual(["vertex", "gemini-3-pro"]);
    expect(parseModelName("google:gemini-3-pro", "vertex")).toEqual(["google", "gemini-3-pro"]);
    expect(parseModelName("google:tuned:custom", "vertex")).toEqual(["google", "tuned:custom"]);
  });

  it("needs a key only for the providers it is asked for", () => {
    const models = createModelRegistry(loadEnv({}));
    expect(() => models.languageModel("anthropic:claude-opus-5-5")).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => models.languageModel("google:gemini-3-pro")).toThrow(
      /GOOGLE_GENERATIVE_AI_API_KEY/,
    );
    expect(() => models.languageModel("vertex:gemini-3-pro")).toThrow(/GOOGLE_VERTEX_PROJECT/);
    // A bare name belongs to the default provider, which is Vertex AI.
    expect(() => models.languageModel("gemini-3-pro")).toThrow(/GOOGLE_VERTEX_PROJECT/);
    expect(
      createModelRegistry(loadEnv({ GOOGLE_VERTEX_PROJECT: "my-project" })).languageModel(
        "vertex:gemini-3-pro",
      ),
    ).toBeDefined();
    expect(() => models.languageModel("mystery:model")).toThrow(/Unknown model provider "mystery"/);
    expect(
      createModelRegistry(loadEnv({ GOOGLE_GENERATIVE_AI_API_KEY: "g" })).languageModel(
        "google:gemini-3-pro",
      ),
    ).toBeDefined();
  });

  it("switches publishers per Vertex model and runs Claude with Google credentials", async () => {
    const { fetch, requests, bodies } = provider(anthropicStep, [{ text: "Done." }]);
    const models = createModelRegistry(
      loadEnv({ GOOGLE_VERTEX_PROJECT: "my-project", GOOGLE_VERTEX_LOCATION: "us-east5" }),
      { fetch },
    );
    expect(models.languageModel("gemini-3-pro")).toMatchObject({ provider: "google.vertex.chat" });
    const id = "claude-sonnet-4-5@20250929";
    const model = models.languageModel(id);
    expect(model).toMatchObject({ provider: "googleVertex.anthropic.messages" });
    expect(models.languageModel(`vertex:${id}`)).toMatchObject({
      provider: "googleVertex.anthropic.messages",
    });
    expect(models.languageModel("vertex:gemini-3-pro")).toMatchObject({
      provider: "google.vertex.chat",
    });

    expect((await chat(model, "medium")).text).toBe("Done.");
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.url).toBe(
      `https://us-east5-aiplatform.googleapis.com/v1/projects/my-project/locations/us-east5/publishers/anthropic/models/${id}:streamRawPredict`,
    );
    expect(request.headers.get("authorization")).toBe("Bearer test-token");
    const body = (await bodies())[0]!;
    expect(body).toMatchObject({ anthropic_version: "vertex-2023-10-16", stream: true });
    expect(body).not.toHaveProperty("fallbacks");
    expect(body.tools).toContainEqual(expect.objectContaining({ name: "message_parent" }));
    expect(JSON.stringify(body.tools)).not.toContain('"strict"');
  });

  it("runs a chat on Gemini with its tools and effort", async () => {
    const { fetch, requests, bodies } = provider(geminiStep);
    const models = createModelRegistry(loadEnv({ GOOGLE_GENERATIVE_AI_API_KEY: "test-key" }), {
      fetch,
    });
    const answer = await chat(models.languageModel("google:gemini-3-pro"), "high");
    expect(answer.text).toBe("Waiting for the port.");
    expect(answer.usage.cachedInputTokens).toBe(80);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toContain("models/gemini-3-pro:streamGenerateContent");
    const [first, second] = await bodies();
    expect(first).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: "high" } },
    });
    expect(JSON.stringify(first!.systemInstruction)).toContain("You are a sub-agent.");
    const [declared] = first!.tools as { functionDeclarations: { name: string }[] }[];
    expect(declared!.functionDeclarations.map((tool) => tool.name)).toEqual([
      "web_fetch",
      "message_parent",
    ]);
    // Bounds are left out of what the model sees; zod enforces them instead.
    expect(JSON.stringify(first!.tools)).not.toMatch(
      /"(minimum|maximum|maxLength|minLength|pattern)"/,
    );
    // The second request carries the outcome back as a tool result.
    expect(JSON.stringify(second!.contents)).toContain("Delivered.");
  });

  it("runs a chat on Anthropic with caching, fallback, effort and strict acting tools", async () => {
    const { fetch, bodies } = provider(anthropicStep);
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_MODEL_PROVIDER: "anthropic",
      AF_AUTHOR_MODEL: "anthropic:claude-opus-5-5",
      ANTHROPIC_API_KEY: "test-key",
    });
    const models = createModelRegistry(env, { fetch });
    expect(models.languageModel("claude-opus-5-5")).toBeDefined();
    const answer = await chat(models.languageModel(env.AF_AUTHOR_MODEL), "high");
    expect(answer.text).toBe("Waiting for the port.");
    expect(answer.usage.cachedInputTokens).toBe(80);
    const [first, second, ...more] = await bodies();
    expect(more).toEqual([]);
    expect(first).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 32_000,
      stream: true,
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
      output_config: { effort: "high" },
    });
    expect(JSON.stringify(first!.system)).toContain("You are a sub-agent.");
    const tools = first!.tools as { name: string; strict?: boolean }[];
    expect(tools.map((tool) => [tool.name, !!tool.strict])).toEqual([
      ["web_fetch", false],
      ["message_parent", true],
    ]);
    // Anthropic rejects bounds in strict tool schemas; zod enforces them instead.
    expect(JSON.stringify(tools)).not.toMatch(/"(minimum|maximum|maxLength|minLength|pattern)"/);
    // The second request carries the outcome back as a tool result.
    expect(JSON.stringify(second!.messages)).toContain("Delivered.");
  });
});
