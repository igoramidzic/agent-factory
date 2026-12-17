import { describe, it, expect, vi } from "vitest";
import { AgentInbox, runAgent, type AgentTool, type AgentEvent } from "../src/agent/loop";
import { ScriptedModel } from "../src/testing";
import { modelMessageSchema, type ModelMessage } from "ai";
import { z } from "zod";
import { MockLanguageModelV4 } from "ai/test";

const done = { tool: "done", input: { answer: "ok" } };
const echo = { tool: "echo", input: { value: "a" } };
const finish = { name: "done", description: "finish", schema: z.object({ answer: z.string() }) };
function options(model: ScriptedModel, work = async () => {}) {
  const tool: AgentTool<{ value: string }> = {
    name: "echo",
    description: "echo",
    schema: z.object({ value: z.string() }),
    describe: (input) => input.value,
    run: async (input) => {
      await work();
      return { content: input.value };
    },
  };
  return {
    role: "author" as const,
    model: model.languageModel("approved"),
    system: "factory policy",
    prompt: "work",
    tools: [tool],
    finish,
    maxTurns: 10,
  };
}

describe("embedded Pi", () => {
  it("runs serially, reports events, and resumes closed checkpoints", async () => {
    const scripted = new ScriptedModel((_role, run) =>
      run === 1
        ? [[{ text: "working" }, echo, { tool: "echo", input: { value: "b" } }], [done]]
        : [[done]],
    );
    const events: AgentEvent[] = [];
    const saved: ModelMessage[][] = [];
    const result = await runAgent({
      ...options(scripted),
      onEvent: (e) => {
        events.push(e);
      },
      onProgress: (m) => {
        saved.push(m);
      },
    });
    expect(events.map((e) => e.type)).toEqual([
      "message",
      "tool",
      "tool_result",
      "tool",
      "tool_result",
    ]);
    expect(result).toMatchObject({
      result: { answer: "ok" },
      turns: 2,
      model: "approved",
      usage: { inputTokens: 20, outputTokens: 10 },
    });
    expect(scripted.requests).toHaveLength(2);
    expect(scripted.requests[0]?.system).toBe("factory policy");
    expect(saved).toHaveLength(1);
    for (const history of [saved[0]!, result.messages]) {
      expect(z.array(modelMessageSchema).parse(history).at(-1)?.role).toBe("tool");
      const resumed = await runAgent({ ...options(scripted), prompt: "resume", history });
      expect(resumed.result.answer).toBe("ok");
      const again = await runAgent({
        ...options(scripted),
        prompt: "continue",
        history: resumed.messages,
      });
      expect(again.messages.slice(0, resumed.messages.length)).toEqual(resumed.messages);
    }
  });
  it("rejects Pi builtins, malformed inputs, and mixed finish batches before any side effect", async () => {
    const work = vi.fn(async () => {});
    const scripted = new ScriptedModel(() => [
      [{ tool: "write", input: { path: "host", content: "x" } }],
      [{ tool: "echo", input: { value: 1 } }],
      [echo, done],
      [done, echo],
      [{ tool: "done", input: { answer: false } }],
      [done],
    ]);
    const result = await runAgent(options(scripted, work));
    expect(result.turns).toBe(6);
    expect(work).not.toHaveBeenCalled();
    expect(scripted.requests[0]?.tools.map((t) => t.name)).toEqual(["echo", "done"]);
    expect(result.messages.filter((m) => m.role === "tool")).toHaveLength(6);
  });
  it.each(["tool", "tool_result"])(
    "stops on a failed %s audit write without sending the error to the model",
    async (phase) => {
      const model = new ScriptedModel(() => [[echo, echo], [done]]);
      const work = vi.fn(async () => {});
      await expect(
        runAgent({
          ...options(model, work),
          onEvent: (event) => {
            if (event.type === phase) throw new Error("private audit failure");
          },
        }),
      ).rejects.toMatchObject({
        reason: "no_result",
        message: "Could not record tool activity.",
      });
      expect(work).toHaveBeenCalledTimes(phase === "tool" ? 0 : 1);
      expect(model.requests).toHaveLength(1);
    },
  );

  it("cancels the active tool and skips later calls", async () => {
    const controller = new AbortController();
    const model = new ScriptedModel(() => [[echo, echo], [done]]);
    const opts = options(model);
    const tool = opts.tools[0]!;
    const run = vi.fn(async (_input: unknown, signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return { content: "stopped" };
    });
    await expect(
      runAgent({ ...opts, tools: [{ ...tool, run }], signal: controller.signal }),
    ).rejects.toMatchObject({ reason: "aborted" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(model.requests).toHaveLength(1);
  });
  it("does not acknowledge steering or leak a provider failure when delivery fails", async () => {
    const inbox = new AgentInbox();
    const receipt = inbox.send("pending");
    const failure = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("private-token");
      },
    });
    await expect(
      runAgent({ ...options(new ScriptedModel(() => [])), inbox, model: failure }),
    ).rejects.toThrow(/^The model request failed\.$/);
    expect(await receipt).toBe(false);
  });
  it("recovers from a provider context error before executing any tool calls", async () => {
    const model = new ScriptedModel((_role, _run, req) =>
      req.tools.length ? [[done]] : [[{ text: "compressed" }]],
    );
    const opts = options(model);
    const delegate = model.languageModel("approved");
    if (typeof delegate === "string" || delegate.specificationVersion !== "v4")
      throw new Error("expected v4 model");
    let calls = 0;
    const retry = new MockLanguageModelV4({
      doStream: async (input) => {
        if (++calls === 1) throw new Error("prompt is too long: 5000 tokens > 4000 maximum");
        return delegate.doStream(input);
      },
    });
    const history: ModelMessage[] = [{ role: "user", content: "brief" }];
    for (let i = 0; i < 6; i++) {
      history.push(
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolName: "echo",
              toolCallId: String(i),
              input: { value: "test" },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolName: "echo",
              toolCallId: String(i),
              output: { type: "text", value: "x".repeat(3000) },
            },
          ],
        },
      );
    }
    const out = await runAgent({ ...opts, model: retry, history });
    expect(out.result.answer).toBe("ok");
    expect(calls).toBe(3);
    expect(out.turns).toBe(2);
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("compressed");
  });
  it("compacts closed exchanges on the same model with no tools or persisted provider details", async () => {
    const model = new ScriptedModel((_role, _run, req) =>
      req.tools.length ? [[done]] : [[{ text: "retained context" }]],
    );
    const history: ModelMessage[] = [{ role: "user", content: "original brief" }];
    for (let i = 0; i < 15; i++) {
      history.push(
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "hidden notes" },
            { type: "tool-call", toolName: "echo", toolCallId: String(i), input: { value: "a" } },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolName: "echo",
              toolCallId: String(i),
              output: { type: "text", value: "x".repeat(22000) },
            },
          ],
        },
      );
    }
    const result = await runAgent({ ...options(model), history });
    expect(model.requests.map((r) => [r.model, r.tools.length])).toEqual([
      ["approved", 0],
      ["approved", 2],
    ]);
    expect(JSON.stringify(model.requests[0])).not.toContain("hidden notes");
    expect(result.messages[0]).toEqual(history[0]);
    expect(JSON.stringify(result.messages[1])).toContain("retained context");
    expect(result.messages.length).toBeLessThan(history.length);
    expect(result.usage.inputTokens).toBe(20);
  });
});
