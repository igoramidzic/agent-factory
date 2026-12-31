import type { LanguageModel } from "@af/core";
import { jsonSchema, streamText, tool, type ModelMessage } from "ai";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createClaudeCode } from "../src/claude-code";
import { claudeStandIn } from "../src/testing";
import { watchModel } from "../src/watched";

afterEach(() => vi.unstubAllEnvs());

function setup(script: string) {
  const { command, noted, remove } = claudeStandIn(script);
  const claude = createClaudeCode({ command });
  onTestFinished(() => {
    claude.stop();
    remove();
  });
  return { claude, noted };
}

const tools = {
  read: tool({ description: "Reads", inputSchema: jsonSchema<object>({ type: "object" }) }),
};
const START: ModelMessage = { role: "user", content: "Review this." };
const results = (...entries: [id: string, text: string][]): ModelMessage => ({
  role: "tool",
  content: entries.map(([toolCallId, value]) => ({
    type: "tool-result",
    toolCallId,
    toolName: "read",
    output: { type: "text", value },
  })),
});

/** One step of a loop such as ours, which runs the tools itself. */
async function step(
  model: LanguageModel,
  messages: ModelMessage[],
  { instructions = "You review.", signal }: { instructions?: string; signal?: AbortSignal } = {},
) {
  const result = streamText({
    model,
    instructions,
    messages,
    tools,
    reasoning: "low",
    maxOutputTokens: 32_000,
    abortSignal: signal,
    onError: () => {},
  });
  await result.consumeStream();
  return {
    text: await result.text,
    calls: (await result.toolCalls).map(({ toolCallId, toolName, input }) => [
      toolCallId,
      toolName,
      input,
    ]),
    finish: await result.finishReason,
    said: (await result.response).messages,
  };
}

const alive = (pid: unknown) => {
  try {
    return process.kill(pid as number, 0);
  } catch {
    return false;
  }
};

describe("Claude through Claude Code", () => {
  it("answers one run in one process, with the results of tools that our loop runs", async () => {
    const { claude, noted } = setup(`
      note({ prompt: await hear(), tools: await tools() });
      answer([{ type: "text", text: "Reading" }, call("c1", { path: "a" }), call("c2", { path: "b" })], "tool_use");
      await Promise.all([run("c2"), run("c1")]);
      say("Done");
    `);
    const watched = watchModel(claude.languageModel("claude-opus"));
    const first = await step(watched.model, [START]);
    expect(first).toMatchObject({
      text: "Reading",
      finish: "tool-calls",
      calls: [
        ["c1", "read", { path: "a" }],
        ["c2", "read", { path: "b" }],
      ],
    });
    const second = await step(
      watched.model,
      [START, ...first.said, results(["c1", "A"], ["c2", "B"])],
      // The loop says this when nothing more can be read. The process has its instructions already.
      { instructions: "You review.\n\nHand it in now." },
    );
    expect(second).toMatchObject({ text: "Done", finish: "stop", calls: [] });
    const [begun, ...ran] = noted();
    expect(begun).toEqual({ prompt: "Review this.", tools: ["read"] });
    expect(ran).toHaveLength(2);
    expect(ran).toContainEqual({ id: "c1", text: "A", isError: false });
    expect(ran).toContainEqual({ id: "c2", text: "B\n\nHand it in now.", isError: false });
    expect(watched).toMatchObject({
      usage: { inputTokens: 200, cachedInputTokens: 140, outputTokens: 18 },
      failure: null,
    });
    expect([...watched.served]).toEqual(["claude-served"]);
  });

  it("uses the plan, never a key, and nothing that the person has set up for themselves", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "costs-money");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "costs-money");
    vi.stubEnv("DATABASE_URL", "private");
    const { claude, noted } = setup(`
      const { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, DATABASE_URL, CLAUDE_CODE_MAX_OUTPUT_TOKENS } = process.env;
      note({ args, env: { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, DATABASE_URL, CLAUDE_CODE_MAX_OUTPUT_TOKENS } });
      say("Hi");
    `);
    await step(claude.languageModel("claude-opus"), [START]);
    const [{ args, env }] = noted() as [{ args: string[]; env: object }];
    expect(env).toEqual({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000" });
    expect(args).toEqual(
      expect.arrayContaining([
        "--model=claude-opus",
        "--effort=low",
        "--system-prompt=You review.",
        "--tools=",
        "--setting-sources=",
        "--strict-mcp-config",
        "--allowedTools=mcp__work",
      ]),
    );
  });

  it("tells the model why a step cannot be used", async () => {
    const { claude, noted } = setup(`
      await hear();
      answer([call("c1", {})], "tool_use");
      await run("c1");
      say("Too early");
      note({ heard: await hear() });
      say("Done");
    `);
    const model = claude.languageModel("claude-opus");
    await step(model, [START]);
    // Our loop drops what it cannot use, so the model's own words are not in here.
    const discard = (content: string): ModelMessage[] => [START, { role: "user", content }];
    expect(await step(model, discard("Send it again."))).toMatchObject({ text: "Too early" });
    expect(await step(model, discard("Go on."))).toMatchObject({ text: "Done" });
    expect(noted()).toEqual([
      { id: "c1", text: "Send it again.", isError: true },
      { heard: "Go on." },
    ]);
  });

  it("keeps the same work apart when it is done twice at once", async () => {
    const { claude } = setup(`
      await hear();
      answer([call("c" + process.pid, {})], "tool_use");
      await run("c" + process.pid);
      say("Done " + process.pid);
    `);
    const texts = await Promise.all(
      [1, 2].map(async () => {
        const model = claude.languageModel("claude-opus");
        const { calls, said } = await step(model, [START]);
        const id = String(calls[0]![0]);
        const { text } = await step(model, [START, ...said, results([id, "A"])]);
        return text === `Done ${id.slice(1)}` && id;
      }),
    );
    expect(texts.every(Boolean)).toBe(true);
    expect(new Set(texts).size).toBe(2);
  });

  it.each([
    [
      "the plan is used up",
      `result({ is_error: true, api_error_status: 429, result: "You've hit your 5-hour limit · resets 5pm" });`,
      "limit",
    ],
    [
      "the plan is used up, as an event says",
      `write({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });`,
      "limit",
    ],
    [
      "usage credits would pay for it",
      `write({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: true } });`,
      "limit",
    ],
    ["it is too busy", `result({ is_error: true, api_error_status: 529, result: "x" });`, "busy"],
    [
      "nobody is signed in",
      `result({ is_error: true, api_error_status: null, api_error: "no_credential", result: "x" });`,
      "key",
    ],
    [
      "a key would pay for it",
      `write({ type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" });`,
      "key",
    ],
    [
      "there is no such model",
      `result({ is_error: true, api_error_status: 404, result: "x" });`,
      "unknown_model",
    ],
    ["it ends without a word", `process.exit(1);`, "unreachable"],
  ])("says why there is no answer when %s", async (_when, script, failure) => {
    const { claude } = setup(`await hear(); ${script} setInterval(() => {}, 1000);`);
    const watched = watchModel(claude.languageModel("claude-opus"));
    await expect(step(watched.model, [START])).rejects.toThrow();
    expect(watched.failure).toBe(failure);
  });

  it("keeps no process for the calls of whoever asks only once", async () => {
    const { claude, noted } = setup(`
      note({ pid: process.pid });
      await hear();
      answer([call("c1", {})], "tool_use");
      setInterval(() => {}, 1000);
    `);
    const { calls } = await step(claude.languageModel("claude-opus", { once: true }), [START]);
    expect(calls).toEqual([["c1", "read", {}]]);
    await expect.poll(() => alive(noted()[0]!["pid"])).toBe(false);
  });

  it("says so when it is not installed", async () => {
    const claude = createClaudeCode({ command: ["/no/such/claude"] });
    onTestFinished(() => claude.stop());
    const watched = watchModel(claude.languageModel("claude-opus"));
    await expect(step(watched.model, [START])).rejects.toThrow();
    expect(watched.failure).toBe("key");
  });

  it("ends the process when the run is cancelled, or everything stops", async () => {
    const script = `note({ pid: process.pid }); setInterval(() => {}, 1000);`;
    const { claude, noted } = setup(script);
    const stop = new AbortController();
    const cancelled = step(claude.languageModel("a"), [START], { signal: stop.signal });
    cancelled.catch(() => {});
    await expect.poll(noted, { timeout: 10_000 }).toHaveLength(1);
    stop.abort();
    await cancelled.catch(() => {});
    await expect.poll(() => alive(noted()[0]!["pid"])).toBe(false);

    const stopped = step(claude.languageModel("b"), [START]);
    stopped.catch(() => {});
    await expect.poll(noted, { timeout: 10_000 }).toHaveLength(2);
    claude.stop();
    await expect(stopped).rejects.toThrow();
    await expect.poll(() => alive(noted()[1]!["pid"])).toBe(false);
  });
});
