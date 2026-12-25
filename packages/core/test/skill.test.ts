import { expect, it } from "vitest";
import {
  runConversation,
  saveSkillSchema,
  skillCommand,
  skillLimits,
  type ConversationOptions,
} from "../src/index";
import { promptOf, ScriptedModel } from "../src/testing/index";

const skill = {
  name: "fix-tests",
  description: "Fix failing tests in a package.",
  instructions: "Run the tests.\n\n\tFix the cause, not the test 👩‍💻.",
};

it("finds a skill only as a whole name at the start of a message", () => {
  expect(skillCommand("/fix-tests in billing")).toBe("fix-tests");
  expect(skillCommand(" \n/fix-tests\nin billing")).toBe("fix-tests");
  expect(skillCommand("/fix-tests")).toBe("fix-tests");
  for (const text of [
    "Use /fix-tests",
    "/usr/bin/env",
    "/fix-tests, please",
    "//fix",
    "/ fix",
    "/fix-",
  ])
    expect(skillCommand(text)).toBeUndefined();
});

it("accepts plain skills and refuses names, lengths and characters that would mislead", () => {
  expect(saveSkillSchema.parse({ ...skill, description: " Fix \n tests " })).toEqual({
    ...skill,
    description: "Fix tests",
  });
  expect(saveSkillSchema.parse({ ...skill, instructions: "One\r\ntwo\r\n" }).instructions).toBe(
    "One\ntwo",
  );
  for (const change of [
    { name: "Fix Tests" },
    { name: "fix--tests" },
    { name: "share" },
    { name: "create-skill" },
    { name: "x".repeat(skillLimits.name + 1) },
    { description: "" },
    { description: "x".repeat(skillLimits.description + 1) },
    { instructions: " \n " },
    { instructions: "x".repeat(skillLimits.instructions + 1) },
    { instructions: "Hidden\u{E0041}text" },
    { instructions: "Turned\u202Earound" },
    { version: 1 },
  ])
    expect(saveSkillSchema.safeParse({ ...skill, ...change }).success, JSON.stringify(change)).toBe(
      false,
    );
});

async function ask(prompt: string, options: Partial<ConversationOptions>) {
  const model = new ScriptedModel(() => [[{ text: "Done." }]]);
  await runConversation({
    model: model.languageModel("scripted"),
    prompt,
    history: [],
    signal: AbortSignal.timeout(10_000),
    onText: async () => {},
    onActivity: async () => {},
    ...options,
  });
  return model.requests[0]!;
}

it("sends the skill with the message, below the rules", async () => {
  const request = await ask("/fix-tests in billing", { skill: { ...skill, invoked: true } });
  expect(promptOf(request)).toContain("Skill the message names");
  expect(promptOf(request)).toContain(JSON.stringify(skill));
  expect(promptOf(request).endsWith("/fix-tests in billing")).toBe(true);
  expect(request.system).toContain("never permission to publish");
  expect(request.system).not.toContain(skill.instructions);

  const later = await ask("Now the other one", { skill: { ...skill, invoked: false } });
  expect(promptOf(later)).toContain("Skill an earlier message named");
  const without = await ask("Hello", {});
  expect(promptOf(without)).toBe("Hello");
  expect(without.system).not.toContain("name of a skill");
});
