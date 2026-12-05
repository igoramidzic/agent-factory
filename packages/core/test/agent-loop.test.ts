import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentError, runAgent, type AgentTool } from "../src/agent/loop";
import { resolveInWorkdir, toolSpec, truncateMiddle } from "../src/agent/tools";
import type { ModelProvider, ModelRequest, ModelResponse } from "../src/ports/model";
import { ScriptedModel } from "../src/testing";

const finishSchema = z.object({ answer: z.string() });
const finish = { schema: finishSchema, spec: toolSpec("done", "finish", finishSchema) };

const echoSchema = z.object({ value: z.string() });
function echoTool(calls: string[]): AgentTool {
  const tool: AgentTool<z.infer<typeof echoSchema>> = {
    spec: toolSpec("echo", "echo", echoSchema),
    schema: echoSchema,
    describe: (input) => input.value,
    run: async (input) => {
      calls.push(input.value);
      return { content: `echo:${input.value}` };
    },
  };
  return tool;
}

const base = {
  role: "author" as const,
  modelName: "m",
  system: "s",
  prompt: "p",
  finish,
  maxTurns: 5,
};

describe("runAgent", () => {
  it("returns a closed conversation that a later run continues", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel((_agent, run) =>
      run === 1
        ? [
            [
              { tool: "echo", input: { value: "a" } },
              { tool: "done", input: { answer: "first" } },
              { tool: "echo", input: { value: "never" } },
            ],
          ]
        : [[{ tool: "done", input: { answer: "second" } }]],
    );
    const first = await runAgent({ ...base, model, tools: [echoTool(calls)] });
    expect(first.result).toEqual({ answer: "first" });
    // Calls after the finish call are not run, but every call gets a result, so
    // the conversation is valid to send again.
    expect(calls).toEqual(["a"]);
    const closing = first.messages.at(-1)!;
    expect(closing.role).toBe("user");
    expect(closing.content.map((block) => block.type)).toEqual([
      "tool_result",
      "tool_result",
      "tool_result",
    ]);

    const second = await runAgent({
      ...base,
      model,
      tools: [echoTool(calls)],
      prompt: "and now this",
      history: first.messages,
    });
    expect(second.result).toEqual({ answer: "second" });
    const request = model.requests.at(-1)!;
    // The new prompt joins the closing tool results: roles still alternate.
    expect(request.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(request.messages[2]!.content.at(-1)).toEqual({ type: "text", text: "and now this" });
    expect(first.messages).toHaveLength(3);
    expect(first.messages[2]!.content).toHaveLength(3);
  });

  it("runs tools, feeds results back in one message, and returns the finish input", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel(() => [
      [
        { text: "working" },
        { tool: "echo", input: { value: "a" } },
        { tool: "echo", input: { value: "b" } },
      ],
      [{ tool: "done", input: { answer: "42" } }],
    ]);
    const events: string[] = [];
    const run = await runAgent({
      ...base,
      model,
      tools: [echoTool(calls)],
      onEvent: (event) =>
        void events.push(event.type === "tool" ? `tool:${event.summary}` : `msg:${event.text}`),
    });
    expect(run.result).toEqual({ answer: "42" });
    expect(calls).toEqual(["a", "b"]);
    expect(events).toEqual(["msg:working", "tool:a", "tool:b"]);
    const second = model.requests[1]!;
    expect(second.messages).toHaveLength(3);
    expect(second.messages[2]!.content.map((b) => b.type)).toEqual(["tool_result", "tool_result"]);
    expect(run.usage.inputTokens).toBe(20);
  });

  it("returns validation errors to the model instead of running the tool", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel(() => [
      [{ tool: "echo", input: { value: 1 } }],
      [{ tool: "nope", input: {} }],
      [{ tool: "done", input: { wrong: true } }],
      [{ tool: "done", input: { answer: "ok" } }],
    ]);
    const run = await runAgent({ ...base, model, tools: [echoTool(calls)] });
    expect(run.result.answer).toBe("ok");
    expect(calls).toEqual([]);
    const results = model.requests.slice(1).map((r) => r.messages.at(-1)!.content[0]!);
    expect(results.every((b) => b.type === "tool_result" && b.isError)).toBe(true);
  });

  it("nudges a model that stops without submitting, then gives up", async () => {
    const nudged = new ScriptedModel(() => [
      [{ text: "I think I am done." }],
      [{ tool: "done", input: { answer: "x" } }],
    ]);
    const run = await runAgent({ ...base, model: nudged, tools: [] });
    expect(run.result.answer).toBe("x");
    expect(nudged.requests[1]!.messages.at(-1)!.content[0]).toMatchObject({ type: "text" });

    const silent = new ScriptedModel(() => [[{ text: "a" }], [{ text: "b" }], [{ text: "c" }]]);
    await expect(runAgent({ ...base, model: silent, tools: [] })).rejects.toMatchObject({
      reason: "no_result",
    });
  });

  it("stops at the turn budget", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel(() =>
      Array.from({ length: 20 }, (_, i) => [{ tool: "echo", input: { value: String(i) } }]),
    );
    await expect(
      runAgent({ ...base, maxTurns: 3, model, tools: [echoTool(calls)] }),
    ).rejects.toBeInstanceOf(AgentError);
    expect(calls.length).toBeLessThanOrEqual(5);
  });

  it("does not run tool calls from a response cut off at the output limit", async () => {
    const calls: string[] = [];
    let n = 0;
    const model: ModelProvider = {
      id: "cut",
      async generate(request: ModelRequest): Promise<ModelResponse> {
        n++;
        const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 };
        if (n === 1) {
          return {
            content: [{ type: "tool_call", id: "c1", name: "echo", input: { value: "partial" } }],
            stopReason: "max_tokens",
            usage,
            model: request.model,
          };
        }
        return {
          content: [{ type: "tool_call", id: "c2", name: "done", input: { answer: "ok" } }],
          stopReason: "tool_calls",
          usage,
          model: request.model,
        };
      },
    };
    const run = await runAgent({ ...base, model, tools: [echoTool(calls)] });
    expect(run.result.answer).toBe("ok");
    expect(calls).toEqual([]);
  });

  it("raises on refusal and on abort", async () => {
    const refusing: ModelProvider = {
      id: "r",
      generate: async (request) => ({
        content: [],
        stopReason: "refusal",
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        model: request.model,
      }),
    };
    await expect(runAgent({ ...base, model: refusing, tools: [] })).rejects.toMatchObject({
      reason: "refusal",
    });

    const controller = new AbortController();
    controller.abort("cancel");
    const model = new ScriptedModel(() => []);
    await expect(
      runAgent({ ...base, model, tools: [], signal: controller.signal }),
    ).rejects.toMatchObject({
      reason: "aborted",
    });
  });
});

describe("tool helpers", () => {
  it("produces strict JSON schemas", () => {
    const spec = toolSpec("t", "d", z.object({ a: z.string(), b: z.number().int().nullable() }));
    expect(spec.inputSchema).toMatchObject({
      type: "object",
      required: ["a", "b"],
      additionalProperties: false,
    });
    expect(spec.inputSchema).not.toHaveProperty("$schema");
  });

  it("confines paths to the workspace", () => {
    expect(resolveInWorkdir("/workspace", "src/a.ts")).toBe("/workspace/src/a.ts");
    expect(resolveInWorkdir("/workspace", "/workspace/a.ts")).toBe("/workspace/a.ts");
    expect(() => resolveInWorkdir("/workspace", "../etc/passwd")).toThrow(/outside/);
    expect(() => resolveInWorkdir("/workspace", "/etc/passwd")).toThrow(/outside/);
  });

  it("truncates the middle of long output", () => {
    const text = `${"a".repeat(500)}${"b".repeat(500)}`;
    const cut = truncateMiddle(text, 100);
    expect(cut.startsWith("aaaa")).toBe(true);
    expect(cut.endsWith("bbbb")).toBe(true);
    expect(cut).toContain("omitted");
    expect(truncateMiddle("short", 100)).toBe("short");
  });
});
