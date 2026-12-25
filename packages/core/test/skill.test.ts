import { expect, it } from "vitest";
import {
  builtInSkill,
  runConversation,
  saveSkillSchema,
  skillCommand,
  skillLimits,
  type ConversationOptions,
  type RepositoryToolActivity,
  type SkillWriter,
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

type Steps = ReturnType<ConstructorParameters<typeof ScriptedModel>[0]>;
const summary = { id: "s1", name: "review", description: "Review a change." };

/** A chat that works by /create-skill, for someone who already has a skill. */
async function write(steps: Steps, more: Partial<SkillWriter> = {}) {
  const model = new ScriptedModel(() => steps);
  const events: RepositoryToolActivity[] = [];
  const proposed: Parameters<SkillWriter["propose"]>[] = [];
  await runConversation({
    model: model.languageModel("scripted"),
    prompt: "/create-skill for tests",
    history: [],
    signal: AbortSignal.timeout(10_000),
    onText: async () => {},
    onActivity: async (event) => void events.push(event),
    skill: { ...builtInSkill("create-skill"), invoked: true },
    skillWriter: {
      skills: [summary],
      draft: null,
      read: async () => ({
        ...summary,
        instructions: "Be kind.",
        version: 4,
        createdAt: "",
        updatedAt: "",
      }),
      propose: async (...input) => {
        proposed.push(input);
        return { draft: { id: "d1", name: input[0].name } };
      },
      ...more,
    },
  });
  return {
    model,
    proposed,
    finished: events.filter((event) => event.phase === "finished"),
    /** What the model was told after its last call. */
    told: JSON.stringify(model.requests.at(-1)!.messages.at(-1)),
  };
}
const propose = (input: object) => ({
  tool: "propose_skill",
  input: { ...skill, changes: null, ...input },
});

it("drafts a skill for the user to decide on, and keeps its text out of the chat's events", async () => {
  const { model, proposed, finished, told } = await write([
    [propose({ description: " Fix\n tests " })],
    [{ text: "Here it is." }],
  ]);
  const request = model.requests[0]!;
  expect(promptOf(request)).toContain("built into this app");
  expect(promptOf(request)).toContain(
    JSON.stringify([{ name: "review", description: "Review a change." }]),
  );
  expect(request.system).not.toContain("No tools are available");
  expect(proposed).toEqual([[{ ...skill, description: "Fix tests" }, undefined]]);
  expect(told).toContain("Drafted.");
  expect(finished).toMatchObject([
    { tool: "propose_skill", isError: false, skillDraft: { id: "d1", name: "fix-tests" } },
  ]);
  expect(JSON.stringify(finished)).not.toContain("Fix the cause");
});

it("changes a skill only after reading it", async () => {
  const change = propose({ name: "review", changes: "/review" });
  const blind = await write([[change], [{ text: "Sorry." }]]);
  expect(blind.proposed).toEqual([]);
  expect(blind.told).toContain("read_skill first");
  const read = { tool: "read_skill", input: { name: "review" } };
  const { proposed, model } = await write([[read], [change], [{ text: "Done." }]]);
  expect(JSON.stringify(model.requests[1]!.messages.at(-1))).toContain("Be kind.");
  expect(proposed[0]![1]).toEqual({ id: "s1", version: 4 });
});

it("says why a skill cannot be drafted", async () => {
  for (const [input, reason] of [
    [{ name: "share" }, "already a command"],
    [{ instructions: "Use password = 'hunter2222'" }, "Leave out credentials"],
    [{ instructions: "Hid\u200Bden" }, "hidden characters"],
  ] as const) {
    const { proposed, told, finished } = await write([[propose(input)], [{ text: "Sorry." }]]);
    expect(proposed).toEqual([]);
    expect(told).toContain(reason);
    expect(finished).toMatchObject([{ isError: true }]);
  }
  const taken = await write([[propose({})], [{ text: "Sorry." }]], {
    propose: async () => ({ refused: "taken" }),
  });
  expect(taken.told).toContain("Choose another name");
  const broken = await write([[propose({})], [{ text: "Sorry." }]], {
    propose: async () => {
      throw new Error("private detail");
    },
  });
  expect(broken.told).toContain("could not be reached");
  expect(broken.told).not.toContain("private detail");
});

it("tells the agent what became of its latest draft", async () => {
  const { model } = await write([[{ text: "Shorter, then." }]], {
    draft: { ...skill, status: "pending" },
  });
  expect(promptOf(model.requests[0]!)).toContain("has not decided on it yet");
  expect(promptOf(model.requests[0]!)).toContain(JSON.stringify(skill));
});

it("leaves the app's skills out where their tools are missing", async () => {
  const request = await ask("/create-skill", {
    skill: { ...builtInSkill("create-skill"), invoked: true },
  });
  expect(promptOf(request)).toBe("/create-skill");
});
