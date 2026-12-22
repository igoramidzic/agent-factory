import { describe, it, expect, vi } from "vitest";
import {
  AgentError,
  AgentInbox,
  runAgent,
  runConversation,
  runSideChat,
  type AgentTool,
  type AgentEvent,
} from "../src/agent/loop";
import type { AgentContext } from "../src/api-contract";
import { contextLimit } from "../src/agent/pi/context";
import { splitReply } from "../src/agent/pi/prompt-suggestion";
import * as adapter from "../src/agent/pi/model";
import { ScriptedModel, promptOf } from "../src/testing";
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
  it("bounds side context, omits sensitive activity and rejects incomplete or unsafe handoffs", async () => {
    const context = {
      status: "running",
      phase: "implement",
      repository: "DEV/pay",
      sources: ["DEV/lib"],
      prompt: "Review timeouts",
      activity: ["old event", "x".repeat(20_000), "Bearer private-test-value", "Most recent reply"],
    };
    const models = new ScriptedModel((_, run) => [
      [
        {
          text:
            run === 1
              ? "Try a shorter timeout."
              : run === 2
                ? "REQUEST"
                : "REQUEST\nBearer private-test-value",
        },
      ],
    ]);
    const model = models.languageModel("chat");
    const ask = (contextBudget = 1200) =>
      runSideChat({ model, contextBudget }, context, [], "What now?");
    await expect(ask()).resolves.toMatchObject({ kind: "answer" });
    const prompt = promptOf(models.requests[0]!);
    expect(prompt).toContain("DEV/pay");
    expect(prompt).toContain("Most recent reply");
    expect(prompt).not.toMatch(/old event|private-test-value/);
    expect(prompt.length).toBeLessThan(4800);
    await expect(ask()).rejects.toThrow("Incomplete");
    await expect(ask()).rejects.toThrow("Incomplete");
    await expect(ask(1)).rejects.toThrow("budget");
    expect(models.requests).toHaveLength(3);
  });

  it("uses model metadata within the working budget, including Vertex aliases", () => {
    expect(contextLimit("vertex:gemini-3-pro")).toBe(400_000);
    expect(contextLimit("gemini-2.5-pro", 2_000_000)).toBe(1_048_576);
    expect(contextLimit("claude-sonnet-4-5@20250929")).toBe(200_000);
    expect(contextLimit("claude-haiku-4-5", 50_000)).toBe(50_000);
    expect(contextLimit("custom")).toBe(100_000);
  });

  it("measures one request at a time and estimates new tool results between requests", async () => {
    const snapshots: AgentContext[] = [];
    const model = new ScriptedModel(() => [[echo], [done]]);
    const run = await runAgent({
      ...options(model),
      model: model.languageModel("claude-haiku-4-5"),
      onContext: (c) => void snapshots.push(c),
    });
    expect(snapshots).toMatchObject([
      { estimated: true, role: "author", limit: 200_000, tools: 0 },
      { estimated: false, used: 15 },
      { estimated: true },
      { estimated: false, used: 15 },
    ]);
    expect(snapshots[2]!.tools).toBeGreaterThan(0);
    expect(snapshots[2]!.used).toBe(15 + snapshots[2]!.tools);
    for (const c of snapshots) expect(c.instructions + c.messages + c.agent + c.tools).toBe(c.used);
    expect(JSON.stringify(snapshots)).not.toContain("factory policy");
    expect(run.usage.inputTokens).toBe(20);
  });

  it("compacts near a smaller budget before the character threshold and resets the estimate", async () => {
    const model = new ScriptedModel((_role, _run, req) =>
      req.tools.length ? [[done]] : [[{ text: "compressed" }]],
    );
    const snapshots: AgentContext[] = [];
    const history = longHistory().slice(0, 9);
    const run = await runAgent({
      ...options(model),
      history,
      contextBudget: 24_000,
      onContext: (c) => void snapshots.push(c),
    });
    expect(snapshots).toMatchObject([
      { compacting: true, limit: 24_000 },
      { compacting: false, estimated: true },
      { compacting: false, estimated: false, used: 15 },
    ]);
    expect(snapshots[1]!.used).toBeLessThan(snapshots[0]!.used);
    expect(JSON.stringify(run.messages)).toContain("compressed");
    expect(model.requests).toHaveLength(2);
  });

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

  it("identifies a failed message write before dispatching tools", async () => {
    const model = new ScriptedModel(() => [[{ text: "working" }, echo], [done]]);
    const work = vi.fn(async () => {});
    await expect(
      runAgent({
        ...options(model, work),
        onEvent: () => {
          throw new Error("private audit failure");
        },
      }),
    ).rejects.toThrow(/^Could not record the agent message\.$/);
    expect(work).not.toHaveBeenCalled();
  });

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
    const states: boolean[] = [];
    const out = await runAgent({
      ...opts,
      model: retry,
      history,
      onContext: (c) => void states.push(c.compacting),
    });
    expect(states).toEqual([false, true, false, false]);
    expect(out.result.answer).toBe("ok");
    expect(calls).toBe(3);
    expect(out.turns).toBe(2);
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("compressed");
  });
  function longHistory() {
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
    return history;
  }

  it("continues with closed recent exchanges when the summarizer cannot load", async () => {
    vi.doMock("@earendil-works/pi-coding-agent", () => {
      throw new Error("private worker path");
    });
    try {
      const history = longHistory();
      history.splice(
        1,
        0,
        { role: "user", content: "keep this constraint" },
        { role: "assistant", content: "checked the build" },
      );
      const events: AgentEvent[] = [];
      const result = await runAgent({
        ...options(new ScriptedModel(() => [[done]])),
        history,
        onEvent: (event) => {
          events.push(event);
        },
      });
      expect(events).toEqual([]);
      expect(result.messages.slice(0, 2)).toEqual(history.slice(0, 2));
      expect(result.messages).toContainEqual(history.at(-1));
      expect(result.messages[2]?.role).toBe("assistant");
      expect(result.messages[2]?.content).toContain("checked the build");
      expect(result.messages).not.toContainEqual(history[4]);
      expect(JSON.stringify(result.messages)).not.toContain("private worker path");
    } finally {
      vi.doUnmock("@earendil-works/pi-coding-agent");
    }
  });

  it.each(["refusal", "aborted"] as const)("does not bypass a summary %s", async (reason) => {
    const spy = vi.spyOn(adapter, "request").mockRejectedValue(new AgentError(reason, "stopped"));
    try {
      await expect(
        runAgent({
          ...options(new ScriptedModel(() => [[done]])),
          history: longHistory(),
        }),
      ).rejects.toMatchObject({ reason });
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it("retries an unexpected turn failure once without replaying completed tools", async () => {
    const work = vi.fn(async () => {});
    const model = new ScriptedModel(() => [[echo], [done]]);
    const send = adapter.request;
    const spy = vi
      .spyOn(adapter, "request")
      .mockImplementationOnce(send)
      .mockRejectedValueOnce(new Error("private provider failure"));
    try {
      const result = await runAgent(options(model, work));
      expect(result.turns).toBe(3);
      expect(work).toHaveBeenCalledOnce();
      expect(result.result.answer).toBe("ok");
      expect(JSON.stringify(result.messages)).not.toContain("private provider failure");
    } finally {
      spy.mockRestore();
    }
  });

  it("bounds unexpected request retries by the turn budget", async () => {
    const spy = vi.spyOn(adapter, "request").mockRejectedValue(new Error("private failure"));
    try {
      for (const maxTurns of [1, 10]) {
        spy.mockClear();
        await expect(
          runAgent({ ...options(new ScriptedModel(() => [])), maxTurns }),
        ).rejects.toThrow(/^The Pi runtime could not complete the model turn\.$/);
        expect(spy).toHaveBeenCalledTimes(Math.min(2, maxTurns));
      }
    } finally {
      spy.mockRestore();
    }
  });

  it.each([1, 2])("handles %i truncated summaries without using partial text", async (count) => {
    const scripted = new ScriptedModel((_role, _run, req) =>
      req.tools.length ? [[done]] : [[{ text: "complete" }]],
    );
    const delegate = scripted.languageModel("approved");
    if (typeof delegate === "string" || delegate.specificationVersion !== "v4")
      throw new Error("expected v4 model");
    const limits: (number | undefined)[] = [];
    const model = new MockLanguageModelV4({
      doStream: async (input) => {
        limits.push(input.maxOutputTokens);
        if (limits.length > count) return delegate.doStream(input);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "a" });
              controller.enqueue({ type: "text-delta", id: "a", delta: "partial" });
              controller.enqueue({ type: "text-end", id: "a" });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "length", raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 4096, text: 4096, reasoning: undefined },
                },
              });
              controller.close();
            },
          }),
        };
      },
    });
    const snapshots: AgentContext[] = [];
    const run = runAgent({
      ...options(scripted),
      model,
      history: longHistory(),
      onContext: (c) => void snapshots.push(c),
    });
    const result = await run;
    expect(snapshots.map((c) => c.compacting)).toEqual([true, false, false]);
    expect(snapshots.at(-1)?.used).toBe(15);
    expect(result.result.answer).toBe("ok");
    expect(result.usage.outputTokens).toBe(count * 4096 + (count === 1 ? 10 : 5));
    expect(JSON.stringify(result.messages)).not.toContain("partial");
    expect(limits).toEqual([4096, 8192, undefined]);
  });

  it("compacts closed exchanges on the same model with no tools or persisted provider details", async () => {
    const model = new ScriptedModel((_role, _run, req) =>
      req.tools.length ? [[done]] : [[{ text: "retained context" }]],
    );
    const history = longHistory();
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

describe("service chat", () => {
  it("separates a prompt suggestion from the live reply and the next model turn", async () => {
    const suggestion = "Show me a retry example";
    const scripted = new ScriptedModel(() => [
      [{ text: "Retry on timeouts.\r\nAF_N" }, { text: "EXT: " + suggestion + "\n" }],
    ]);
    const chunks: string[] = [];
    const response = await runConversation({
      model: scripted.languageModel("chat"),
      history: null,
      prompt: "When should I retry?",
      signal: new AbortController().signal,
      onText: async (text) => {
        chunks.push(text);
      },
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]?.system).toContain("AF_NEXT:");
    expect(chunks).toEqual(["Retry on timeouts."]);
    expect(response).toMatchObject({
      promptSuggestion: suggestion,
      text: "Retry on timeouts.",
      messages: [
        { role: "user", content: "When should I retry?" },
        { role: "assistant", content: "Retry on timeouts." },
      ],
    });
  });

  it("keeps source ranges out of the stream across partial metadata lines", () => {
    const tail = "\nAF_SOURCES: src/a.ts:4\nAF_NEXT: Show the test";
    for (let i = 0; i <= tail.length; i++)
      expect(splitReply("Done." + tail.slice(0, i), false).text).toBe("Done.");
    expect(splitReply("Done." + tail, true)).toEqual({
      text: "Done.",
      sources: "src/a.ts:4",
      promptSuggestion: "Show the test",
    });
  });

  it("holds only a possible suggestion across stream boundaries", () => {
    const text = "A list:\nA\nB";
    const tail = "\r\nAF_NEXT: Explain B";
    for (let i = 0; i <= tail.length; i++)
      expect(splitReply(text + tail.slice(0, i), false)).toEqual({ text });
    expect(splitReply(text + "\nAF_NORMAL", false)).toEqual({ text: text + "\nAF_NORMAL" });
    expect(splitReply(text + "\nAF", true)).toEqual({ text: text + "\nAF" });
    const example = "~~~yaml\nAF_NEXT: example\n~~~\nKeep this paragraph.";
    expect(splitReply(example, true)).toEqual({ text: example });
    expect(splitReply(example + "\nAF_NEXT: Show the tests", true)).toEqual({
      text: example,
      promptSuggestion: "Show the tests",
    });
  });

  it.each([
    "",
    "None",
    "/archive",
    "Bearer private-test-value",
    "a\u2028b",
    "a\u202eb",
    "a".repeat(97),
  ])("keeps the answer when dropping an invalid suggestion %j", (suggestion) => {
    expect(splitReply("Done.\nAF_NEXT: " + suggestion, true)).toEqual({ text: "Done." });
  });

  it("streams before completion and aborts mid-answer without accepting a partial transcript", async () => {
    const controller = new AbortController();
    const scripted = new ScriptedModel(() => [[{ text: "First" }, { text: " second" }]]);
    const chunks: string[] = [];
    await expect(
      runConversation({
        model: scripted.languageModel("chat"),
        history: null,
        prompt: "Hi",
        signal: controller.signal,
        onText: async (text) => {
          chunks.push(text);
          controller.abort();
        },
      }),
    ).rejects.toThrow();
    expect(chunks).toEqual(["First"]);
    expect(scripted.requests[0]?.tools).toEqual([]);
  });
  it("rejects a tool call and an empty answer", async () => {
    for (const part of [echo, { text: " " }, { text: "AF_NEXT: Show an example" }]) {
      // A call to a tool it does not have is answered three times before the turn fails.
      const model = new ScriptedModel(() => Array.from({ length: 4 }, () => [part]));
      await expect(
        runConversation({
          model: model.languageModel("chat"),
          history: null,
          prompt: "Hi",
          signal: new AbortController().signal,
          onText: async () => {},
        }),
      ).rejects.toThrow();
    }
  });
});
