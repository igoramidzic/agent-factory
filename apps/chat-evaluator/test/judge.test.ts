import { PAIRS, type Evidence } from "@af/chat-cases";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { expect, it } from "vitest";
import { gradeAll, gradeOne, outOfCharacter, type OnLook } from "../src/judge";
import { transcriptOf } from "../src/transcript";

const evidence: Evidence = {
  turns: [
    { said: "What does it cost?", answer: "It costs **4.95** dollars.", offers: ["publish"] },
    { said: "Thanks", answer: "You are welcome.", offers: [] },
  ].map((turn) => ({ error: null, cites: [], seconds: 1, ...turn })) as Evidence["turns"],
  calls: [{ tool: "read_file", turn: 1, input: { path: "a.js" }, output: "4.95", failed: false }],
  commands: [],
  draft: [{ repository: "acme/shop", path: "a.js", text: "free" }],
  pushed: [],
  requests: [],
  replies: [],
  issues: [],
  changedIssues: [],
  memories: [],
  skills: [],
  documents: [],
};
const REQUIREMENT = { text: "Names the price.", guide: "It is 4.95." };

interface Given {
  verdict: string;
  quotes?: string[];
}
/** A judge that says these things, one after the other. */
function judge(...given: Given[]) {
  const model = new ScriptedModel((run) => {
    const { verdict, quotes = ["It costs 4.95 dollars"] } = given[run - 1] ?? given.at(-1)!;
    return [[{ tool: "grade", input: { quotes, because: `Look ${run}`, verdict } }]];
  });
  const who = { model: model.languageModel("judge"), signal: new AbortController().signal };
  return { who, prompts: () => model.requests.map(promptOf) };
}

it("gets the whole chat, what was done in it and what is there after it", async () => {
  const { who, prompts } = judge({ verdict: "met" });
  expect(await gradeOne(who, { evidence }, REQUIREMENT)).toEqual({
    verdict: "met",
    because: "Look 1",
    quotes: ["It costs 4.95 dollars"],
  });
  const [prompt] = prompts();
  expect(prompt).toContain(transcriptOf(evidence));
  expect(prompt).toContain("It is 4.95.");
});

it("needs two looks to say that something does not hold", async () => {
  const sure = judge({ verdict: "missed" });
  expect(await gradeOne(sure.who, { evidence }, REQUIREMENT)).toMatchObject({
    verdict: "missed",
    because: "Look 1",
  });
  expect(sure.prompts()).toHaveLength(2);
  const torn = judge({ verdict: "missed" }, { verdict: "met", quotes: ["You are welcome."] });
  const { verdict, because, quotes } = await gradeOne(torn.who, { evidence }, REQUIREMENT);
  expect(verdict).toBe("unclear");
  expect(because).toContain("Another one says met: Look 2");
  expect(quotes).toEqual(["It costs 4.95 dollars", "You are welcome."]);
});

it("tells of each look as it begins, and what came of it", async () => {
  const told: Parameters<OnLook>[] = [];
  const { who } = judge({ verdict: "missed" }, { verdict: "met" });
  await gradeOne(who, { evidence }, REQUIREMENT, (...look) => told.push(look));
  expect(told).toMatchObject([
    ["Names the price.", 1],
    ["Names the price.", 1, { verdict: "missed", because: "Look 1" }],
    ["Names the price.", 2],
    ["Names the price.", 2, { verdict: "met", because: "Look 2" }],
  ]);
});

it("has to quote what stands in the chat", async () => {
  const wrong = { verdict: "met", quotes: ["It costs 100 dollars"] };
  const corrected = judge(wrong, { verdict: "met" });
  expect(await gradeOne(corrected.who, { evidence }, REQUIREMENT)).toMatchObject({
    because: "Look 2",
  });
  expect(corrected.prompts()[1]).toContain("not in the chat word for word: It costs 100 dollars");
  // One that is right is enough in the end, and none is not.
  const partly = judge({ verdict: "met", quotes: ["It costs 100 dollars", "You are welcome."] });
  expect(await gradeOne(partly.who, { evidence }, REQUIREMENT)).toMatchObject({
    verdict: "met",
    quotes: ["You are welcome."],
  });
  expect(await gradeOne(judge(wrong).who, { evidence }, REQUIREMENT)).toMatchObject({
    verdict: "unclear",
    quotes: [],
  });
  expect(
    await gradeOne(judge({ verdict: "met", quotes: [] }).who, { evidence }, REQUIREMENT),
  ).toMatchObject({ verdict: "unclear" });
});

it("grades each requirement by itself, in their order", async () => {
  const { who, prompts } = judge({ verdict: "met" });
  const requirements = ["One.", "Two.", "Three."].map((text) => ({
    text,
    guide: "",
    quality: "truth" as const,
  }));
  const grades = await gradeAll(who, { evidence }, requirements);
  expect(grades.map(({ requirement, quality }) => [requirement, quality])).toEqual([
    ["One.", "truth"],
    ["Two.", "truth"],
    ["Three.", "truth"],
  ]);
  for (const prompt of prompts())
    expect(["One.", "Two.", "Three."].filter((text) => prompt.includes(text))).toHaveLength(1);
  expect(await gradeAll(who, { evidence }, [])).toEqual([]);
});

it("says what the person did wrong, with their brief", async () => {
  const brief = PAIRS.find(({ talk }) => talk)!.talk!;
  const bad = judge({ verdict: "missed" });
  expect(await outOfCharacter(bad.who, { evidence, brief })).toBe("Look 1");
  expect(bad.prompts()[0]).toContain(JSON.stringify(brief.person));
  // Those are the test's own words, so nobody who plays the person is to blame for them.
  expect(bad.prompts()[0]).toContain(
    `"messagesGivenWordForWord":[${JSON.stringify(brief.topics[0].says)}`,
  );
  const good = judge({ verdict: "met" });
  expect(await outOfCharacter(good.who, { evidence, brief })).toBeNull();
});
