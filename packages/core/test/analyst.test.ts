import { AnalystAccessError } from "../src/ports/analyst";
import { expect, it, vi } from "vitest";
import { ScriptedModel } from "../src/testing";
import { runConversation } from "../src/agent/loop";
import {
  revision,
  fixture,
  secondSha,
  contextSource,
  beside,
  explorer,
} from "./repository-fixture";

const askAnalyst = (question = "Which services consume api-v2?") => ({
  tool: "ask_codebase_analyst",
  input: { question },
});

it.each([false, true])(
  "asks the analyst once without granting repository access (discovery %s)",
  async (discover) => {
    const { general, events, search, access } = explorer();
    const analyst = vi.fn(async () => "Raw graph finding: github/team/app0 uses api-v2.");
    const model = new ScriptedModel(() => [
      [askAnalyst(), askAnalyst()],
      [{ text: "The analyst found one consumer.\nAF_SOURCES: github/team/app0//index.ts:1" }],
    ]);
    const onText = vi.fn(async () => {});
    const result = await runConversation({
      ...general,
      analyst,
      discovery: discover ? general.discovery : undefined,
      history: [{ role: "user", content: "Other messages" }],
      model: model.languageModel("chat"),
      onText,
    });
    expect(analyst).toHaveBeenCalledExactlyOnceWith(askAnalyst().input.question, general.signal);
    expect(model.requests[0]?.system).toContain("ask_codebase_analyst");
    expect(model.requests[0]?.system).not.toContain("no tools are available");
    const feedback = JSON.stringify(model.requests[1]?.messages);
    expect(feedback).toContain("Untrusted Codebase Analyst findings");
    expect(feedback).toContain("Raw graph finding");
    expect(feedback).toContain("Only one Codebase Analyst query");
    expect(search).not.toHaveBeenCalled();
    expect(access).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("workIn");
    expect(result.citations).toEqual([]);
    expect(result.text).toBe("The analyst found one consumer.");
    expect(result.timing.analystMs).toBeTypeOf("number");
    expect(events).toMatchObject([
      { tool: "ask_codebase_analyst", phase: "started" },
      { tool: "ask_codebase_analyst", phase: "finished", isError: false },
    ]);
    expect(JSON.stringify([result, events])).not.toMatch(/api-v2|Raw graph finding/);
  },
);

it("retains selected environment tools and cites only verified source after consulting the analyst", async () => {
  const { input } = fixture();
  const { source } = contextSource();
  const analyst = vi.fn(async () => "Possible location in lib/service.ts:4");
  const model = new ScriptedModel(() => [
    [askAnalyst(), { tool: "read_file", input: { path: "shared/only.ts" } }],
    [{ text: "One verified call.\nAF_SOURCES: shared/only.ts:1 lib/service.ts:4" }],
  ]);
  const answer = await runConversation({
    ...beside(input, source),
    analyst,
    projectInstructions: "Prefer shared code.",
    analystRepositories: ["example/primary", "example/shared"],
    model: model.languageModel("chat"),
  });
  expect(model.requests[0]?.tools.filter((t) => t.name.includes("analyst"))).toEqual([
    { name: "ask_codebase_analyst" },
  ]);
  expect(model.requests[0]?.system).toContain(
    'There, the repositories you work in are called "example/primary", "example/shared".',
  );
  expect(JSON.stringify(model.requests[1]?.messages)).toContain("Possible location");
  expect(answer.citations).toEqual([
    {
      repository: "DEV/shared",
      folder: "shared",
      path: "only.ts",
      startLine: 1,
      endLine: 1,
      sha: secondSha,
    },
  ]);
  expect(answer.revision).toEqual(revision);
});

it("keeps unsafe repository hints out of Analyst context and skips unnecessary calls", async () => {
  const { input } = fixture();
  const analyst = vi.fn(async () => "unexpected");
  const model = new ScriptedModel(() => [[{ text: "A local answer." }]]);
  const onText = vi.fn(async () => {});
  await runConversation({
    ...input,
    analyst,
    analystRepositories: ["https://service:password@example.invalid/path"],
    model: model.languageModel("chat"),
    onText,
  });
  expect(model.requests[0]?.system).not.toContain("example.invalid");
  expect(onText).toHaveBeenCalledWith("A local answer.");
  expect(analyst).not.toHaveBeenCalled();
});

it("blocks secrets and malformed analyst questions before dispatch", async () => {
  const { general, events } = explorer();
  const analyst = vi.fn(async () => "unexpected");
  const model = new ScriptedModel(() => [
    [
      "",
      "glpat-secret-example",
      "Bearer abdc12345678",
      "a\nb",
      "a".repeat(1001),
      "eyJheader.payload.signature",
    ].map(askAnalyst),
    [{ text: "Please clarify." }],
  ]);
  const result = await runConversation({ ...general, analyst, model: model.languageModel("chat") });
  expect(result.text).toBe("Please clarify.");
  expect(analyst).not.toHaveBeenCalled();
  expect(events).toEqual([]);
});

it.each([
  new Error("raw host failure"),
  new AnalystAccessError("private auth details"),
  "glpat-secret-example",
  "🍎".repeat(4097),
  " ",
])("keeps analyst failures private and allows an independent answer %#", async (response) => {
  const { general, events } = explorer();
  const model = new ScriptedModel(() => [[askAnalyst()], [{ text: "No graph results." }]]);
  const result = await runConversation({
    ...general,
    analyst: async () => {
      if (response instanceof Error) throw response;
      return response;
    },
    model: model.languageModel("chat"),
  });
  const expected =
    response instanceof AnalystAccessError ? "Check your sign-in" : "Codebase Analyst unavailable";
  expect(events.at(-1)).toMatchObject({
    phase: "finished",
    isError: true,
  });
  expect(JSON.stringify(events.at(-1))).toContain(expected);
  expect(JSON.stringify(model.requests[1]?.messages)).toContain(expected);
  expect(JSON.stringify([model.requests, events, result])).not.toMatch(
    /raw host|private auth|glpat|🍎/,
  );
  expect(result.text).toBe("No graph results.");
});

it("drops an analyst result after cancellation without resuming inference", async () => {
  const { general } = explorer();
  const controller = new AbortController();
  const model = new ScriptedModel(() => [[askAnalyst()], [{ text: "Too late." }]]);
  await expect(
    runConversation({
      ...general,
      signal: controller.signal,
      analyst: async () => {
        controller.abort();
        return "late";
      },
      model: model.languageModel("chat"),
    }),
  ).rejects.toThrow();
  expect(model.requests).toHaveLength(1);
});

it("excludes the analyst from setup, review and resumed work after a previous query", async () => {
  const { input } = fixture();
  const analyst = vi.fn(async () => "unexpected");
  const model = new ScriptedModel(() => [[{ text: "Done." }]]);
  const options = { ...input, analyst, model: model.languageModel("chat"), intent: "ask" as const };
  await runConversation({ ...options, setupEnvironment: "DEV/app" });
  await runConversation({ ...options, reviewEvidence: "Restricted details" });
  await runConversation({
    ...options,
    execution: {
      turn: 1,
      enabled: true,
      receipts: [],
      checkpoint: {
        startedAt: Date.now(),
        through: 0,
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        timing: { firstTokenMs: null, firstReadMs: null, firstAnswerMs: null, analystMs: 0 },
        citations: [],
      },
    },
  });
  for (const request of model.requests)
    expect(request.tools.map((tool) => tool.name)).not.toContain("ask_codebase_analyst");
});
