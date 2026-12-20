import { expect, it } from "vitest";
import { chatChoice, currentChoice, ladder, modelName, modelNames } from "../src/lib/models";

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

it("reflects the last queued settings and lets a new message restore the current model", () => {
  const queued = [{ model: "c" }, { effort: "medium" as const }, {}];
  const task = { model: "a" };
  expect(chatChoice(models, task, queued, {}).choice).toMatchObject({
    model: "c",
    effort: "medium",
  });
  expect(chatChoice(models, task, queued, { model: "a" }).changes).toEqual({
    model: "a",
    effort: "medium",
  });
  expect(chatChoice(models, task, [], {}).changes).toBeUndefined();
});

it("changes only thinking when a chat's original model has left the list", () => {
  expect(chatChoice(models, { model: "retired" }, [], { effort: "low" })).toMatchObject({
    unavailable: false,
    choice: { model: "retired", effort: "low" },
    changes: { effort: "low" },
  });
});

const pairs = (stops: { model: string; effort: string }[]) =>
  stops.map((stop) => `${stop.model}:${stop.effort}`);

it("offers every pair while there are six or fewer", () => {
  expect(pairs(ladder({ available: ["a", "b"], default: "a" }))).toEqual([
    "a:low",
    "a:medium",
    "a:high",
    "b:low",
    "b:medium",
    "b:high",
  ]);
});

it("spreads at most six steps from lightest to strongest, keeping the default", () => {
  expect(pairs(ladder(models))).toEqual(["a:low", "a:high", "b:low", "b:high", "c:low", "c:high"]);
  expect(pairs(ladder({ ...models, effort: "medium" }))).toEqual([
    "a:low",
    "a:high",
    "b:medium",
    "b:high",
    "c:low",
    "c:high",
  ]);
  const many = {
    available: ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
    default: "m4",
    effort: "low" as const,
  };
  const stops = pairs(ladder(many));
  expect(stops).toHaveLength(6);
  expect(stops[0]).toBe("m1:low");
  expect(stops.at(-1)).toBe("m8:high");
  expect(stops).toContain("m4:low");
});

it("moves a recommended choice that left the slider to its nearest step", () => {
  expect(currentChoice(models, { model: "b", effort: "medium" })).toEqual({
    model: "b",
    effort: "low",
    pinned: false,
  });
  expect(currentChoice(models, { model: "b", effort: "medium", pinned: true }).effort).toBe(
    "medium",
  );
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
  expect(currentChoice({ ...models, effort: undefined }, { model: "a", pinned: true }).effort).toBe(
    "medium",
  );
});
