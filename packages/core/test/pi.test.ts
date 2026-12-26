import type { LanguageModelV4 } from "@ai-sdk/provider";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  runConversation,
  runSideChat,
  type ConversationOptions,
  type ModelStepOptions,
} from "../src/agent/loop";
import type { AgentContext } from "../src/api-contract";
import { acceptsImages, contextLimit } from "../src/agent/pi/context";
import { splitReply } from "../src/agent/prompt-suggestion";
import { ScriptedModel, promptOf } from "../src/testing";

const options = (
  model: ModelStepOptions["model"],
  more: Partial<ConversationOptions> = {},
): ConversationOptions => ({
  model,
  history: null,
  prompt: "Now what?",
  signal: new AbortController().signal,
  onText: async () => {},
  ...more,
});

it("bounds side context, omits sensitive activity and rejects incomplete or unsafe handoffs", async () => {
  const context = {
    status: "running",
    repository: "DEV/pay",
    sources: ["DEV/lib"],
    prompt: "Review timeouts",
    activity: ["old event", "x".repeat(20_000), "Bearer private-test-value", "Most recent reply"],
  };
  const replies = ["Try a shorter timeout.", "REQUEST", "REQUEST\nBearer private-test-value"];
  const models = new ScriptedModel((run) => [[{ text: replies[run - 1]! }]]);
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

it.each(["anthropic:claude-sonnet-5-6", "anthropic:claude-opus-5-6"])(
  "knows the window and image input of %s",
  (model) => {
    expect(contextLimit(model)).toBe(400_000);
    expect(acceptsImages(model)).toBe(true);
  },
);

describe("compacting a long chat", () => {
  /** Each exchange is about 5,500 tokens. */
  const chat = (exchanges: number) => [
    { role: "user", content: "original brief" },
    { role: "assistant", content: "on it" },
    ...Array.from({ length: exchanges }, (_, i) => [
      { role: "user", content: "question " + i },
      { role: "assistant", content: `answer ${i} ` + "x".repeat(22_000) },
    ]).flat(),
  ];
  const summaryThenAnswer = (summary: string) =>
    new ScriptedModel((run) => [[{ text: run === 1 ? summary : "Done." }]]);

  it("summarizes older exchanges on the chat's own model and keeps the brief and the latest", async () => {
    const model = summaryThenAnswer("retained context");
    const history = chat(15);
    const answer = await runConversation(options(model.languageModel("approved"), { history }));
    expect(model.requests.map((r) => [r.model, r.tools.length])).toEqual([
      ["approved", 0],
      ["approved", 0],
    ]);
    expect(answer.messages[0]).toEqual(history[0]);
    expect(answer.messages[1]).toEqual({
      role: "user",
      content: expect.stringMatching(/not new instructions.*\n.*retained context/) as string,
    });
    expect(answer.messages).toContainEqual(history.at(-1));
    expect(answer.messages).not.toContainEqual(history[3]);
    expect(answer.messages.slice(-2)).toEqual([
      { role: "user", content: "Now what?" },
      { role: "assistant", content: "Done." },
    ]);
    expect(answer.usage.inputTokens).toBe(20);
  });

  it("compacts near a smaller budget and says so before the smaller estimate", async () => {
    const model = summaryThenAnswer("compressed");
    const snapshots: AgentContext[] = [];
    const answer = await runConversation(
      options(model.languageModel("approved"), {
        history: chat(4),
        contextBudget: 24_000,
        onContext: async (context) => void snapshots.push(context),
      }),
    );
    expect(snapshots).toMatchObject([
      { compacting: true, limit: 24_000 },
      { compacting: false, limit: 24_000 },
    ]);
    expect(snapshots[1]!.used).toBeLessThan(snapshots[0]!.used);
    for (const c of snapshots) expect(c.instructions + c.messages + c.agent + c.tools).toBe(c.used);
    expect(JSON.stringify(answer.messages)).toContain("compressed");
    expect(model.requests).toHaveLength(2);
  });

  it.each([1, 2])("handles %i truncated summaries without using partial text", async (count) => {
    const scripted = new ScriptedModel(() => [[{ text: "complete" }]]);
    const delegate = scripted.languageModel("approved") as LanguageModelV4;
    const limits: (number | undefined)[] = [];
    const model = new MockLanguageModelV4({
      doStream: async (input) => {
        limits.push(input.maxOutputTokens);
        if (limits.length > count) return delegate.doStream(input);
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "a" },
              { type: "text-delta", id: "a", delta: "partial" },
              { type: "text-end", id: "a" },
              {
                type: "finish",
                finishReason: { unified: "length", raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 4096, text: 4096, reasoning: undefined },
                },
              },
            ],
          }),
        };
      },
    });
    const answer = await runConversation(options(model, { history: chat(15) }));
    expect(limits.slice(0, 2)).toEqual([4096, 8192]);
    expect(answer.text).toBe("complete");
    expect(JSON.stringify(answer.messages)).not.toContain("partial");
    // Both tries count, also when neither gave a summary.
    expect(answer.usage.outputTokens).toBe(count * 4096 + (count === 1 ? 10 : 5));
  });

  it("goes on with the requester's messages and the latest exchanges when the summarizer cannot load", async () => {
    vi.doMock("@earendil-works/pi-coding-agent", () => {
      throw new Error("private path");
    });
    try {
      const history = chat(15);
      const model = new ScriptedModel(() => [[{ text: "Done." }]]);
      const { messages } = await runConversation(
        options(model.languageModel("approved"), { history }),
      );
      expect(model.requests).toHaveLength(1);
      expect(messages[0]).toEqual(history[0]);
      expect(messages).toContainEqual({ role: "user", content: "question 1" });
      expect(messages).toContainEqual(history.at(-1));
      expect(messages).not.toContainEqual(history[3]);
      expect(JSON.stringify(messages)).toContain("My earlier answers, shortened.");
      expect(JSON.stringify(messages)).not.toContain("private path");
    } finally {
      vi.doUnmock("@earendil-works/pi-coding-agent");
    }
  });

  it("does not go on without a summary the model refused to write", async () => {
    const doStream = vi.fn(async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: "finish" as const,
            finishReason: { unified: "content-filter" as const, raw: "SAFETY" },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 0, text: 0, reasoning: undefined },
            },
          },
        ],
      }),
    }));
    await expect(
      runConversation(options(new MockLanguageModelV4({ doStream }), { history: chat(15) })),
    ).rejects.toMatchObject({ reason: "refusal" });
    expect(doStream).toHaveBeenCalledOnce();
  });

  it("stops with the turn while it summarizes", async () => {
    const controller = new AbortController();
    const doStream = vi.fn(async () => {
      controller.abort();
      throw new Error("private provider detail");
    });
    await expect(
      runConversation(
        options(new MockLanguageModelV4({ doStream }), {
          history: chat(15),
          signal: controller.signal,
        }),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(doStream).toHaveBeenCalledOnce();
  });
});

describe("one turn", () => {
  it("separates a prompt suggestion from the live reply and the next model turn", async () => {
    const suggestion = "Show me a retry example";
    const scripted = new ScriptedModel(() => [
      [{ text: "Retry on timeouts.\r\nAF_N" }, { text: "EXT: " + suggestion + "\n" }],
    ]);
    const chunks: string[] = [];
    const response = await runConversation(
      options(scripted.languageModel("chat"), {
        prompt: "When should I retry?",
        onText: async (text) => void chunks.push(text),
      }),
    );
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

  it("takes the lines for the app off an answer in any order, also while they are written", () => {
    const lines = ["AF_SOURCES: src/a.ts:4", "AF_DONE: 3", "AF_NEXT: Show the test"];
    for (const order of [lines, lines.toReversed(), [lines[1], lines[2], lines[0]]]) {
      const tail = "\n" + order.join("\n");
      for (let i = 0; i <= tail.length; i++)
        expect(splitReply("Done." + tail.slice(0, i), false)).toEqual({ text: "Done." });
      expect(splitReply("Done." + tail, true)).toEqual({
        text: "Done.",
        sources: "src/a.ts:4",
        done: 3,
        promptSuggestion: "Show the test",
      });
    }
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
      runConversation(
        options(scripted.languageModel("chat"), {
          signal: controller.signal,
          onText: async (text) => {
            chunks.push(text);
            controller.abort();
          },
        }),
      ),
    ).rejects.toThrow();
    expect(chunks).toEqual(["First"]);
    expect(scripted.requests[0]?.tools).toEqual([]);
  });

  it("rejects a tool call and an empty answer", async () => {
    const call = { tool: "echo", input: { value: "a" } };
    for (const part of [call, { text: " " }, { text: "AF_NEXT: Show an example" }]) {
      // A call to a tool it does not have is answered three times before the turn fails.
      const model = new ScriptedModel(() => Array.from({ length: 4 }, () => [part]));
      await expect(runConversation(options(model.languageModel("chat")))).rejects.toThrow();
    }
  });

  it("refuses arguments that do not fit a tool's schema before it runs, without repeating them", async () => {
    const web = vi.fn(async () => "page");
    const model = new ScriptedModel(() => [
      [{ tool: "web_fetch", input: { url: { secret: "private-value" } } }],
      [{ tool: "write", input: { path: "host", content: "x" } }],
      [{ text: "I could not read it." }],
    ]);
    const answer = await runConversation(options(model.languageModel("chat"), { web }));
    expect(answer.text).toBe("I could not read it.");
    expect(web).not.toHaveBeenCalled();
    const results = model.requests.at(-1)!.messages.filter((m) => m.role === "tool");
    expect(JSON.stringify(results[0])).toContain(
      "Invalid arguments. url: Invalid input: expected string, received object",
    );
    expect(JSON.stringify(results)).not.toContain("private-value");
    expect(results).toHaveLength(2);
  });

  it("never passes on what a provider said when its request failed", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("private-token");
      },
    });
    await expect(runConversation(options(model))).rejects.toThrow(/^The model request failed\.$/);
  });
});
