import { expect, it } from "vitest";
import { modelName, modelNames } from "../src/model-name";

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

it("falls back to the whole ID for two dates of one model", () => {
  const ids = ["vertex:claude-opus-4@20250514", "vertex:claude-opus-4@20250801"];
  expect([...modelNames(ids).values()]).toEqual(ids);
});

it("names an ID that is there twice once", () => {
  expect([...modelNames(["a:one", "a:one"]).values()]).toEqual(["One"]);
});
