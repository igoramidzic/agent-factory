import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel } from "@af/core";
import { jsonSchema, streamText, tool, type ModelMessage } from "ai";
import { describe, expect, it, onTestFinished } from "vitest";
import { serveClaudeCode } from "../src/claude-code/api-server";
import { claudeStandIn } from "../src/testing";
import { watchModel } from "../src/watched";

async function setup(script: string) {
  const { command, noted, remove } = claudeStandIn(script);
  const server = await serveClaudeCode({ command });
  onTestFinished(async () => {
    await server.stop();
    remove();
  });
  const provider = createAnthropic({ baseURL: server.url, apiKey: server.key });
  return { server, noted, model: provider("claude-opus") };
}

const toolsOf = (...names: string[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      tool({ description: name, inputSchema: jsonSchema<object>({ type: "object" }) }),
    ]),
  );
const user = (content: string): ModelMessage => ({ role: "user", content });
const assistant = (content: string): ModelMessage => ({ role: "assistant", content });
const result = (toolCallId: string, value: string): ModelMessage => ({
  role: "tool",
  content: [{ type: "tool-result", toolCallId, toolName: "read", output: { type: "text", value } }],
});

/** One request of a program that knows only the API. */
async function ask(
  model: LanguageModel,
  messages: ModelMessage[],
  { instructions = "You help.", tools = toolsOf("read") } = {},
) {
  const asked = streamText({
    model,
    instructions,
    messages,
    tools,
    reasoning: "low",
    maxOutputTokens: 9000,
    maxRetries: 0,
    onError: () => {},
  });
  await asked.consumeStream();
  return {
    text: await asked.text,
    calls: (await asked.toolCalls).map(({ toolCallId, toolName }) => [toolCallId, toolName]),
    usage: await asked.totalUsage,
    said: (await asked.response).messages,
  };
}

describe("the API of Anthropic, answered by Claude Code", () => {
  it("begins with what was said before, in the order in which it was said", async () => {
    const { model, noted } = await setup(`
      note({ before: before().map(({ type, message, parentUuid }) => [type, message.content[0].text, !!parentUuid]) });
      note({ heard: await hear(), system: flag("system-prompt"), effort: flag("effort"), model: flag("model") });
      say("Blue");
    `);
    const { text, usage } = await ask(model, [
      user("I like blue."),
      assistant("Noted."),
      user("What do I like?"),
    ]);
    expect(text).toBe("Blue");
    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 9 });
    expect(usage.inputTokenDetails.cacheReadTokens).toBe(70);
    expect(noted()).toEqual([
      {
        before: [
          ["user", "I like blue.", false],
          ["assistant", "Noted.", true],
        ],
      },
      { heard: "What do I like?", system: "You help.", effort: "low", model: "claude-opus" },
    ]);
  });

  it("goes on with the same process while tools are called, and tells it of new ones", async () => {
    const { model, noted } = await setup(`
      note({ pid: process.pid, tools: await tools() });
      await hear();
      answer([{ type: "text", text: "I look." }, call("c1", {})], "tool_use");
      await run("c1");
      answer([call("c2", {}, "read_diff")], "tool_use");
      await run("c2");
      say("Done");
    `);
    const messages = [user("Change it.")];
    const first = await ask(model, messages);
    expect(first).toMatchObject({ text: "I look.", calls: [["c1", "read"]] });
    messages.push(...first.said, result("c1", "A"));
    const tools = toolsOf("read", "read_diff");
    const second = await ask(model, messages, { tools });
    expect(second.calls).toEqual([["c2", "read_diff"]]);
    messages.push(...second.said, result("c2", "B"), user("Hurry."));
    const instructions = "You help.\n\nAnswer now.";
    expect(await ask(model, messages, { tools, instructions })).toMatchObject({ text: "Done" });
    const [started, ...then] = noted();
    expect(started).toMatchObject({ tools: ["read"] });
    expect(then).toEqual([
      { tools: ["read", "read_diff"] },
      { id: "c1", text: "A", isError: false },
      { id: "c2", text: "B\n\nHurry.\n\nAnswer now.", isError: false },
    ]);
  });

  it("starts anew with the next message, which comes with what the program kept", async () => {
    const { model, noted } = await setup(`
      note({ remembers: flag("resume") ? before().length : 0 });
      await hear();
      answer([call("c" + process.pid, {})], "tool_use");
      await run("c" + process.pid);
      say("Done");
    `);
    const first = await ask(model, [user("One")]);
    await ask(model, [user("One"), ...first.said, result(first.calls[0]![0]!, "A")]);
    await ask(model, [user("One"), assistant("Done"), user("Two")]);
    expect(noted().filter((entry) => "remembers" in entry)).toEqual([
      { remembers: 0 },
      { remembers: 2 },
    ]);
  });

  it("tells the model why an answer could not be used", async () => {
    const { model, noted } = await setup(`
      await hear();
      answer([call("c1", {})], "tool_use");
      await run("c1");
      say("Again");
    `);
    await ask(model, [user("Go")]);
    const again = await ask(model, [user("Go"), user("It was too long.")]);
    expect(again.text).toBe("Again");
    expect(noted()).toEqual([{ id: "c1", text: "It was too long.", isError: true }]);
  });

  it.each([
    [
      "the plan is used up",
      `write({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });`,
      "limit",
    ],
    [
      "nobody is signed in",
      `result({ is_error: true, api_error: "no_credential", result: "x" });`,
      "key",
    ],
    ["it is busy", `result({ is_error: true, api_error_status: 529, result: "x" });`, "busy"],
  ])("lets the program know when %s", async (_when, script, failure) => {
    const { model } = await setup(`await hear(); ${script} setInterval(() => {}, 1000);`);
    const watched = watchModel(model);
    await expect(ask(watched.model, [user("Go")])).rejects.toThrow();
    expect(watched.failure).toBe(failure);
  });

  it("cannot go on with calls that it knows nothing of", async () => {
    const { model } = await setup(`say("Never");`);
    const call = { type: "tool-call" as const, toolCallId: "gone", toolName: "read", input: {} };
    const messages: ModelMessage[] = [
      user("Go"),
      { role: "assistant", content: [call] },
      result("gone", "A"),
    ];
    const watched = watchModel(model);
    await expect(ask(watched.model, messages)).rejects.toThrow();
    expect(watched.failure).toBe("unreachable");
  });

  it("answers nobody else", async () => {
    const { server } = await setup(`say("Never");`);
    const send = (key: string, path = "/messages", body: object = {}) =>
      fetch(server.url + path, {
        method: "POST",
        headers: { "x-api-key": key },
        body: JSON.stringify(body),
      }).then(({ status }) => status);
    expect(await send("another")).toBe(401);
    expect(await send(server.key, "/models")).toBe(404);
    expect(await send(server.key)).toBe(400);
  });
});
