import type { ModelMessage } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AgentError,
  AgentInbox,
  runAgent,
  type AgentTool,
  type FinishTool,
} from "../src/agent/loop";
import { resolveInWorkdir, truncateMiddle } from "../src/agent/tools";
import { ScriptedModel, type ScriptedRequest } from "../src/testing";

const finish: FinishTool<{ answer: string }> = {
  name: "done",
  description: "finish",
  schema: z.object({ answer: z.string() }),
};

const echoSchema = z.object({ value: z.string() });
function echoTool(calls: string[], delayMs = 0): AgentTool {
  const tool: AgentTool<z.infer<typeof echoSchema>> = {
    name: "echo",
    description: "echo",
    schema: echoSchema,
    describe: (input) => input.value,
    run: async (input) => {
      calls.push(`start:${input.value}`);
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      calls.push(`end:${input.value}`);
      return { content: `echo:${input.value}` };
    },
  };
  return tool;
}

function base(model: ScriptedModel) {
  return {
    role: "author" as const,
    model: model.languageModel("m"),
    system: "s",
    prompt: "p",
    finish,
    maxTurns: 5,
  };
}

/** The tool results the model received as the last message of a request. */
function lastToolOutputs(request: ScriptedRequest) {
  const last = request.messages.at(-1)!;
  if (last.role !== "tool") return [];
  return last.content.flatMap((part) => (part.type === "tool-result" ? [part.output] : []));
}

describe("runAgent", () => {
  it("reports progress after each tool step, as a conversation another run can continue", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel(() => [
      [{ tool: "echo", input: { value: "a" } }],
      [{ text: "thinking aloud" }, { tool: "echo", input: { value: "b" } }],
      [{ tool: "done", input: { answer: "42" } }],
    ]);
    const saved: ModelMessage[][] = [];
    const run = await runAgent({
      ...base(model),
      tools: [echoTool(calls)],
      onProgress: (messages) => void saved.push(messages),
    });
    expect(run.result).toEqual({ answer: "42" });
    // One save per tool step; none for the finishing one.
    expect(saved).toHaveLength(2);
    for (const messages of saved) expect(messages.at(-1)?.role).toBe("tool");
    expect(saved[0]).toHaveLength(3); // prompt, call, result
    expect(saved[1]).toHaveLength(5);
    // What was saved is a prefix of the final conversation.
    expect(run.messages.slice(0, 5)).toEqual(saved[1]);

    // A failing save does not stop the run.
    const failing = await runAgent({
      ...base(
        new ScriptedModel(() => [
          [{ tool: "echo", input: { value: "c" } }],
          [{ tool: "done", input: { answer: "7" } }],
        ]),
      ),
      tools: [echoTool(calls)],
      onProgress: () => {
        throw new Error("database down");
      },
    });
    expect(failing.result).toEqual({ answer: "7" });
  });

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
    const first = await runAgent({ ...base(model), tools: [echoTool(calls)] });
    expect(first.result).toEqual({ answer: "first" });
    // Calls after the finish call are not run, but every call gets a result, so
    // the conversation is valid to send again.
    expect(calls).toEqual(["start:a", "end:a"]);
    expect(first.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"]);
    const closing = first.messages.at(-1)!;
    expect(Array.isArray(closing.content) && closing.content.map((part) => part.type)).toEqual([
      "tool-result",
      "tool-result",
      "tool-result",
    ]);

    const second = await runAgent({
      ...base(model),
      tools: [echoTool(calls)],
      prompt: "and now this",
      history: first.messages,
    });
    expect(second.result).toEqual({ answer: "second" });
    const request = model.requests.at(-1)!;
    expect(request.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(request.messages[3]!.content).toEqual([{ type: "text", text: "and now this" }]);
    expect(second.messages).toHaveLength(6);
  });

  it("runs tools one at a time, reports progress in order, and returns the finish input", async () => {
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
      ...base(model),
      tools: [echoTool(calls, 20)],
      onEvent: (event) =>
        void events.push(
          event.type === "tool"
            ? `tool:${event.summary}`
            : event.type === "tool_result"
              ? `result:${event.output}:${event.durationMs >= 15 ? "timed" : "untimed"}`
              : `msg:${event.text}`,
        ),
    });
    expect(run.result).toEqual({ answer: "42" });
    // The tools share a sandbox, so the second call waits for the first.
    expect(calls).toEqual(["start:a", "end:a", "start:b", "end:b"]);
    expect(events).toEqual([
      "msg:working",
      "tool:a",
      "result:echo:a:timed",
      "tool:b",
      "result:echo:b:timed",
    ]);
    const second = model.requests[1]!;
    expect(second.system).toBe("s");
    expect(second.messages).toHaveLength(3);
    expect(lastToolOutputs(second)).toEqual([
      { type: "text", value: "echo:a" },
      { type: "text", value: "echo:b" },
    ]);
    expect(run.turns).toBe(2);
    expect(run.usage).toEqual({ inputTokens: 20, outputTokens: 10, cachedInputTokens: 0 });
    expect(run.model).toBe("m");
  });

  it("returns invalid calls and tool errors to the model instead of running the tool", async () => {
    const calls: string[] = [];
    const failing: AgentTool = {
      name: "fail",
      description: "fails",
      schema: z.object({}),
      describe: () => "fail",
      run: async () => {
        throw new Error("boom");
      },
    };
    const model = new ScriptedModel(() => [
      [{ tool: "echo", input: { value: 1 } }],
      [{ tool: "nope", input: {} }],
      [{ tool: "fail", input: {} }],
      [{ tool: "done", input: { wrong: true } }],
      [{ tool: "done", input: { answer: "ok" } }],
    ]);
    const run = await runAgent({
      ...base(model),
      maxTurns: 10,
      tools: [echoTool(calls), failing],
    });
    expect(run.result.answer).toBe("ok");
    expect(calls).toEqual([]);
    const outputs = model.requests.slice(1).map((request) => lastToolOutputs(request)[0]);
    expect(outputs).toHaveLength(4);
    for (const output of outputs) expect(output?.type).toMatch(/^error-/);
    expect(outputs[2]).toEqual({ type: "error-text", value: "Tool failed: boom" });
  });

  it("nudges a model that stops without submitting, then gives up", async () => {
    const nudged = new ScriptedModel(() => [
      [{ text: "I think I am done." }],
      [{ tool: "done", input: { answer: "x" } }],
    ]);
    const run = await runAgent({ ...base(nudged), tools: [] });
    expect(run.result.answer).toBe("x");
    const reminder = nudged.requests[1]!.messages.at(-1)!;
    expect(reminder.role).toBe("user");
    expect(JSON.stringify(reminder.content)).toContain("You have not submitted a result.");

    const silent = new ScriptedModel(() => [[{ text: "a" }], [{ text: "b" }], [{ text: "c" }]]);
    await expect(runAgent({ ...base(silent), tools: [] })).rejects.toMatchObject({
      reason: "no_result",
    });
    expect(silent.requests).toHaveLength(3);
  });

  it("stops at the turn budget", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel(() =>
      Array.from({ length: 20 }, (_, i) => [{ tool: "echo", input: { value: String(i) } }]),
    );
    const error = await runAgent({ ...base(model), maxTurns: 3, tools: [echoTool(calls)] }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({ reason: "max_turns" });
    // Three turns, then one more after each of the two reminders.
    expect(model.requests).toHaveLength(5);
    expect(JSON.stringify(model.requests[3]!.messages.at(-1))).toContain(
      "You have used your turn budget.",
    );
  });

  it("raises on refusal and on abort", async () => {
    const refusing = new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "stream-start" as const, warnings: [] },
          {
            type: "finish" as const,
            finishReason: { unified: "content-filter" as const, raw: "refusal" },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 0, text: 0, reasoning: undefined },
            },
          },
        ]),
      }),
    });
    const model = new ScriptedModel(() => []);
    await expect(runAgent({ ...base(model), model: refusing, tools: [] })).rejects.toMatchObject({
      reason: "refusal",
    });

    const controller = new AbortController();
    controller.abort("cancel");
    await expect(
      runAgent({ ...base(model), tools: [], signal: controller.signal }),
    ).rejects.toMatchObject({ reason: "aborted" });
  });
});

describe("inbox", () => {
  /** A tool that sends a message to the running agent the first time it runs. */
  function messenger(inbox: AgentInbox, outcomes: Promise<boolean>[]): AgentTool {
    return {
      name: "look",
      description: "look",
      schema: z.object({}),
      describe: () => "look",
      run: async () => {
        if (outcomes.length === 0) outcomes.push(inbox.send("Use the blue one instead."));
        return { content: "looked" };
      },
    };
  }

  function userTexts(request: ScriptedRequest): string[] {
    return request.messages.flatMap((message) =>
      message.role === "user"
        ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    );
  }

  it("adds a message at the next step and keeps it in the conversation", async () => {
    const model = new ScriptedModel(() => [
      [{ tool: "look", input: {} }],
      [{ tool: "done", input: { answer: "blue" } }],
    ]);
    const inbox = new AgentInbox();
    const outcomes: Promise<boolean>[] = [];
    const run = await runAgent({ ...base(model), tools: [messenger(inbox, outcomes)], inbox });
    expect(run.result.answer).toBe("blue");
    expect(await outcomes[0]).toBe(true);
    // The model saw it right after the tool result, in the same run.
    expect(model.requests).toHaveLength(2);
    expect(model.requests[1]!.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(userTexts(model.requests[1]!).at(-1)).toContain("Use the blue one instead.");
    // The saved conversation has it too, in the same place.
    expect(run.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
      "tool",
    ]);
    expect(JSON.stringify(run.messages[3])).toContain("Use the blue one instead.");
    // Messages sent after the run ended are not delivered.
    expect(await inbox.send("too late")).toBe(false);
  });

  it("does not let the agent finish over a message it has not read", async () => {
    const model = new ScriptedModel(() => [
      [
        { tool: "look", input: {} },
        { tool: "done", input: { answer: "red" } },
      ],
      [{ tool: "done", input: { answer: "blue" } }],
    ]);
    const inbox = new AgentInbox();
    const outcomes: Promise<boolean>[] = [];
    const run = await runAgent({ ...base(model), tools: [messenger(inbox, outcomes)], inbox });
    expect(run.result.answer).toBe("blue");
    expect(await outcomes[0]).toBe(true);
    // The tool results come just before the message.
    const messages = model.requests[1]!.messages;
    expect(messages.map((message) => message.role).slice(-2)).toEqual(["tool", "user"]);
    const refused = lastToolOutputs({ ...model.requests[1]!, messages: messages.slice(0, -1) });
    expect(refused[1]).toMatchObject({ type: "error-text" });
    expect(JSON.stringify(refused[1])).toContain("Not submitted");
  });

  it("carries a message over a reminder, and hands back one the run never reached", async () => {
    const model = new ScriptedModel(() => [
      [{ tool: "look", input: {} }],
      [{ text: "thinking" }],
      [{ tool: "done", input: { answer: "blue" } }],
    ]);
    const inbox = new AgentInbox();
    const outcomes: Promise<boolean>[] = [];
    // One turn of budget: the message cannot land in the first call, so it waits
    // for the call after the reminder.
    const run = await runAgent({
      ...base(model),
      maxTurns: 1,
      tools: [messenger(inbox, outcomes)],
      inbox,
    });
    expect(run.result.answer).toBe("blue");
    expect(await outcomes[0]).toBe(true);
    expect(userTexts(model.requests[1]!).join("\n")).toContain("Use the blue one instead.");

    const never = new AgentInbox();
    const late: Promise<boolean>[] = [];
    const ended = new ScriptedModel(() => [[{ tool: "done", input: { answer: "x" } }]]);
    const finisher: AgentTool = { ...messenger(never, late), name: "unused" };
    await runAgent({ ...base(ended), tools: [finisher], inbox: never });
    expect(late).toEqual([]);
    expect(await never.send("after")).toBe(false);
  });
});

describe("tool schemas", () => {
  it("sends strict-mode schemas to the model and still enforces the full zod schema", async () => {
    const bounded: AgentTool<{ n: number; word: string }> = {
      name: "bounded",
      description: "bounded",
      schema: z.object({ n: z.number().int().min(1), word: z.string().max(3) }),
      describe: () => "bounded",
      run: async () => ({ content: "ran" }),
    };
    const model = new ScriptedModel(() => [
      [{ tool: "bounded", input: { n: 0, word: "toolong" } }],
      [{ tool: "done", input: { answer: "ok" } }],
    ]);
    await runAgent({ ...base(model), tools: [bounded as AgentTool] });
    const sent = model.requests[0]!;
    expect(sent.tools.map((tool) => tool.name)).toEqual(["bounded", "done"]);
    const schema = JSON.stringify(sent.toolSchemas.bounded);
    for (const keyword of ["minimum", "maximum", "maxLength", "$schema"]) {
      expect(schema).not.toContain(keyword);
    }
    expect(sent.toolSchemas.bounded).toMatchObject({
      type: "object",
      required: ["n", "word"],
      additionalProperties: false,
    });
    // The bounds the model never saw are still enforced.
    const output = lastToolOutputs(model.requests[1]!)[0];
    expect(output?.type).toMatch(/^error-/);
    expect(JSON.stringify(output)).toContain("word");
  });
});

describe("tool helpers", () => {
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
