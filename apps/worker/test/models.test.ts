/**
 * The model registry, and what actually goes over the wire to Gemini when the
 * agent loop runs on it. The HTTP client is replaced; nothing leaves the process.
 */

import { authorTools, loadEnv, runAgent, submitWork, type Sandbox } from "@af/core";
import { describe, expect, it } from "vitest";
import { createModelRegistry, parseModelName } from "../src/models";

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
});
