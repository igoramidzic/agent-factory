/**
 * The model registry, and what actually goes over the wire to Anthropic when the
 * agent loop runs on it. The HTTP client is replaced; nothing leaves the process.
 */

import { authorTools, loadEnv, runAgent, submitWork, type Sandbox } from "@af/core";
import { describe, expect, it } from "vitest";
import { createModelRegistry, parseModelName } from "../src/models";

function sse(events: object[]): Response {
  const body = events
    .map(
      (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** One Anthropic turn that calls a single tool. */
function toolTurn(id: string, name: string, input: object): Response {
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
    expect(parseModelName("claude-opus-5-5", "anthropic")).toEqual([
      "anthropic",
      "claude-opus-5-5",
    ]);
    expect(parseModelName("google:gemini-3-pro", "anthropic")).toEqual(["google", "gemini-3-pro"]);
    expect(parseModelName("openai:ft:gpt:custom", "anthropic")).toEqual([
      "openai",
      "ft:gpt:custom",
    ]);
  });

  it("needs a key only for the providers it is asked for", () => {
    const models = createModelRegistry(loadEnv({ ANTHROPIC_API_KEY: "test-key" }));
    expect(models.languageModel("anthropic:claude-opus-5-5")).toBeDefined();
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

  it("runs the agent loop on Anthropic with caching, fallback, effort and strict tools", async () => {
    const bodies: Record<string, unknown>[] = [];
    const turns = [
      toolTurn("1", "bash", { command: "npm test", timeout_seconds: null }),
      toolTurn("2", "submit_work", { title: "T", summary: "S", testing: "ran", responses: [] }),
    ];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return turns.shift() ?? new Response("no more turns", { status: 500 });
    };
    const models = createModelRegistry(loadEnv({ ANTHROPIC_API_KEY: "test-key" }), { fetch });

    const run = await runAgent({
      role: "author",
      model: models.languageModel("anthropic:claude-opus-5-5"),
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
