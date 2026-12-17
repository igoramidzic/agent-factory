import { expect, it } from "vitest";
import { currentChoice, ladder, modelName, modelNames } from "../src/lib/models";

it.each([
  ["vertex:claude-sonnet-4-5@20250929", "Claude Sonnet 4.5"],
  ["anthropic:claude-opus-5-5", "Claude Opus 5.5"],
  ["claude-3-5-haiku-20241022", "Claude 3.5 Haiku"],
  ["vertex:gemini-3-pro", "Gemini 3 Pro"],
  ["vertex:gemini-4-neon", "Gemini 4 Neon"],
  ["google:gemini-2.5-flash-lite", "Gemini 2.5 Flash Lite"],
  ["openai:gpt-5.1-codex", "GPT-5.1 Codex"],
  ["o3-mini", "o3 Mini"],
  ["publishers/google/models/gemini-3-pro", "Gemini 3 Pro"],
  ["vertex:", "vertex:"],
])("names %s as %s", (id, name) => {
  expect(modelName(id)).toBe(name);
});

it("adds the provider only where two names collide", () => {
  expect([
    ...modelNames(["vertex:claude-opus-5-5", "anthropic:claude-opus-5-5", "gemini-3-pro"]).values(),
  ]).toEqual(["Claude Opus 5.5 (vertex)", "Claude Opus 5.5 (anthropic)", "Gemini 3 Pro"]);
});

const models = { available: ["a", "b", "c"], default: "b", effort: "high" as const };

it("steps through every model from light to high thinking", () => {
  expect(ladder(models).map((stop) => `${stop.model}:${stop.effort}`)).toEqual([
    "a:low",
    "a:medium",
    "a:high",
    "b:low",
    "b:medium",
    "b:high",
    "c:low",
    "c:medium",
    "c:high",
  ]);
});

it("keeps a saved choice only while its model is offered", () => {
  expect(currentChoice(models, {})).toEqual({ model: "b", effort: "high", pinned: false });
  expect(currentChoice(models, { model: "c", effort: "low", pinned: true })).toEqual({
    model: "c",
    effort: "low",
    pinned: true,
  });
  expect(currentChoice(models, { model: "gone", effort: "low", pinned: true })).toEqual({
    model: "b",
    effort: "high",
    pinned: false,
  });
  expect(currentChoice({ ...models, effort: undefined }, { model: "a" }).effort).toBe("medium");
});
