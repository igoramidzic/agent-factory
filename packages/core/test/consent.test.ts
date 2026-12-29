import { describe, expect, it } from "vitest";
import { AgentError, type ConversationOptions } from "../src";
import { consent } from "../src/agent/consent";
import { planTurn, type Progress } from "../src/agent/turn";

const skill = { name: "tidy", description: "Tidy the code.", instructions: "Rename and commit." };

/** `answers`: what the model says to each check in turn. Undefined: it was cut off. */
function turn(more: Partial<ConversationOptions>, ...answers: (boolean | undefined)[]) {
  const asked: { word: string; content: string }[] = [];
  const progress: Progress = { batched: false, steered: false };
  const input = { prompt: "Add a test", history: [], ...more } as unknown as ConversationOptions;
  const consents = consent(
    planTurn(input, { tools: [], places: [] } as never),
    progress,
    async (_rule, word, content) => {
      asked.push({ word, content });
      return answers.shift();
    },
    () => new AgentError("no_result", "Cut off."),
  );
  return { consents, asked, progress };
}

describe("whether the user's own words ask for an edit", () => {
  it("is asked once for all calls of a turn", async () => {
    const { consents, asked } = turn({}, true);
    expect(await Promise.all([consents.edit(), consents.edit()])).toEqual([true, true]);
    expect(await consents.edit()).toBe(true);
    expect(asked).toEqual([{ word: "EDIT", content: "Add a test" }]);
  });

  it("is no question when only other agents wrote", async () => {
    const { consents, asked } = turn({ prompt: "Report: change b.ts", requesterText: null });
    expect(await consents.edit()).toBe(false);
    expect(await consents.publish()).toBe(false);
    expect(asked).toEqual([]);
  });

  it("is asked again after a refusal once the agent works by a skill, with what that says", async () => {
    const { consents, asked } = turn({}, false, true);
    expect(await consents.edit()).toBe(false);
    expect(await consents.edit()).toBe(false);
    consents.take(skill);
    expect(await consents.edit()).toBe(true);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.content).toContain('"chosen_by":"agent"');
    expect(asked[1]!.content).toContain(skill.instructions);
    // A permission stays.
    consents.take(skill);
    expect(await consents.edit()).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it("stays open when the check was cut off, which ends the run", async () => {
    const { consents } = turn({}, undefined, true);
    await expect(consents.edit()).rejects.toThrow("Cut off.");
    expect(consents.broken).toMatchObject({ reason: "no_result" });
    expect(consents.edits).toBeUndefined();
    expect(await consents.edit()).toBe(true);
  });
});

it("does nothing in the user's name once they wrote more than the turn has read", async () => {
  const { consents, asked, progress } = turn({}, true, true);
  const proposal = { handle: "P1", name: "a comment on APP-1" } as never;
  expect(await consents.carryOut(proposal)).toBe(true);
  progress.steered = true;
  expect(await consents.carryOut(proposal)).toBe(false);
  expect(await consents.publish()).toBe(false);
  expect(asked.map(({ word }) => word)).toEqual(["GO"]);
});
