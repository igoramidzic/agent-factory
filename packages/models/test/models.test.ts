/**
 * The model registry, and what actually goes over the wire when the
 * agent loop runs on it. The HTTP client is replaced; nothing leaves the process.
 */

import { authorTools, loadEnv, runAgent, submitWork, type Sandbox } from "@af/core";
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

/** One Gemini turn that calls a single tool, as the API streams it. */
function toolTurn(name: string, args: object): Response {
  const chunk = {
    candidates: [
      {
        content: {
          role: "model",
          parts: [{ functionCall: { name, args }, thoughtSignature: "c2ln" }],
        },
        finishReason: "STOP",
      },
    ],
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

function sse(events: object[]): Response {
  const body = events
    .map(
      (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** One Anthropic turn that calls a single tool. */
function anthropicTurn(id: string, name: string, input: object): Response {
  return sse([
    {
      type: "message_start",
      message: {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: `toolu_${id}`, name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 7 },
    },
    { type: "message_stop" },
  ]);
}

const sandbox: Sandbox = {
  id: "fake",
  workdir: "/workspace",
  exec: async () => ({ exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false }),
  readFile: async () => new TextEncoder().encode("hi\n"),
  writeFile: async () => undefined,
  destroy: async () => undefined,
};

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
    const requests: Request[] = [];
    const models = createModelRegistry(
      loadEnv({ GOOGLE_VERTEX_PROJECT: "my-project", GOOGLE_VERTEX_LOCATION: "us-east5" }),
      {
        fetch: async (url, init) => {
          requests.push(new Request(url, init));
          return anthropicTurn("1", "submit_work", {
            title: "T",
            summary: "S",
            testing: "ran",
            responses: [],
          });
        },
      },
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

    const run = await runAgent({
      role: "author",
      model,
      system: "You are the author.",
      prompt: "Do the task.",
      tools: authorTools(sandbox),
      finish: submitWork,
      maxTurns: 2,
      effort: "medium",
    });
    expect(run.result.title).toBe("T");
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.url).toBe(
      `https://us-east5-aiplatform.googleapis.com/v1/projects/my-project/locations/us-east5/publishers/anthropic/models/${id}:streamRawPredict`,
    );
    expect(request.headers.get("authorization")).toBe("Bearer test-token");
    const body = (await request.json()) as { tools: object[] };
    expect(body).toMatchObject({ anthropic_version: "vertex-2023-10-16", stream: true });
    expect(body).not.toHaveProperty("fallbacks");
    expect(body.tools).toContainEqual(expect.objectContaining({ name: "submit_work" }));
    expect(JSON.stringify(body.tools)).not.toContain('"strict"');
  });

  it("runs the agent loop on Gemini with its tools and effort", async () => {
    const bodies: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const turns = [
      toolTurn("bash", { command: "npm test", timeout_seconds: null }),
      toolTurn("submit_work", { title: "T", summary: "S", testing: "ran", responses: [] }),
    ];
    const fetch: typeof globalThis.fetch = async (url, init) => {
      urls.push(url instanceof Request ? url.url : url.toString());
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return turns.shift() ?? new Response("no more turns", { status: 500 });
    };
    const models = createModelRegistry(loadEnv({ GOOGLE_GENERATIVE_AI_API_KEY: "test-key" }), {
      fetch,
    });

    const run = await runAgent({
      role: "author",
      model: models.languageModel("google:gemini-3-pro"),
      system: "You are the author.",
      prompt: "Do the task.",
      tools: authorTools(sandbox),
      finish: submitWork,
      maxTurns: 5,
      effort: "high",
    });

    expect(run.result.title).toBe("T");
    expect(run.model).toBe("gemini-3-pro");
    expect(run.usage.cachedInputTokens).toBe(80);
    expect(bodies).toHaveLength(2);
    expect(urls[0]).toContain("models/gemini-3-pro:streamGenerateContent");
    const first = bodies[0]!;
    expect(first).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: "high" } },
    });
    expect(JSON.stringify(first.systemInstruction)).toContain("You are the author.");
    const [declared] = first.tools as { functionDeclarations: { name: string }[] }[];
    expect(declared!.functionDeclarations.map((tool) => tool.name)).toEqual([
      "bash",
      "read_file",
      "write_file",
      "edit_file",
      "submit_work",
    ]);
    // Bounds are left out of what the model sees; zod enforces them instead.
    expect(JSON.stringify(first.tools)).not.toMatch(
      /"(minimum|maximum|maxLength|minLength|pattern)"/,
    );
    // The second request carries the bash result back as a tool result.
    expect(JSON.stringify(bodies[1]!.contents)).toContain("exit code: 0");
  });

  it("runs the agent loop on Anthropic with caching, fallback, effort and strict tools", async () => {
    const bodies: Record<string, unknown>[] = [];
    const turns = [
      anthropicTurn("1", "bash", { command: "npm test", timeout_seconds: null }),
      anthropicTurn("2", "submit_work", {
        title: "T",
        summary: "S",
        testing: "ran",
        responses: [],
      }),
    ];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return turns.shift() ?? new Response("no more turns", { status: 500 });
    };
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_MODEL_PROVIDER: "anthropic",
      AF_AUTHOR_MODEL: "anthropic:claude-opus-5-5",
      AF_REVIEWER_MODEL: "claude-opus-5-5",
      ANTHROPIC_API_KEY: "test-key",
    });
    expect(env.AF_SANDBOX_RUNTIME).toBe("podman");
    const models = createModelRegistry(env, { fetch });
    expect(models.languageModel(env.AF_REVIEWER_MODEL)).toBeDefined();

    const run = await runAgent({
      role: "author",
      model: models.languageModel(env.AF_AUTHOR_MODEL),
      system: "You are the author.",
      prompt: "Do the task.",
      tools: authorTools(sandbox),
      finish: submitWork,
      maxTurns: 5,
      effort: "high",
    });

    expect(run.result.title).toBe("T");
    expect(run.model).toBe("claude-opus-5-5");
    expect(run.usage.cachedInputTokens).toBe(80);
    expect(bodies).toHaveLength(2);
    const first = bodies[0]!;
    expect(first).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 32_000,
      stream: true,
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
      output_config: { effort: "high" },
    });
    expect(JSON.stringify(first.system)).toContain("You are the author.");
    const tools = first.tools as { name: string; strict?: boolean }[];
    expect(tools.map((tool) => tool.name)).toEqual([
      "bash",
      "read_file",
      "write_file",
      "edit_file",
      "submit_work",
    ]);
    expect(tools.every((tool) => tool.strict === true)).toBe(true);
    // Anthropic rejects bounds in strict tool schemas; zod enforces them instead.
    expect(JSON.stringify(tools)).not.toMatch(/"(minimum|maximum|maxLength|minLength|pattern)"/);
    // The second request carries the bash result back as a tool result.
    expect(JSON.stringify(bodies[1]!.messages)).toContain("exit code: 0");
  });
});
