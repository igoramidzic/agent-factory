import type { Talk, Turn } from "@af/chat-cases";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { expect, it } from "vitest";
import { OutOfCharacter, talk, type Move } from "../src/person";

const TALK: Talk = {
  person: "You sell things.",
  knows: ["The limit is 60 dollars."],
  topics: [
    { wants: "You want to know what it costs.", says: "What does it cost?" },
    { wants: "You want it to be free." },
    { wants: "You want a merge request.", says: "Open the merge request." },
  ],
  judged: [],
};
const turn = (more: Partial<Turn> = {}): Turn => ({
  said: "Something",
  answer: "An answer",
  error: null,
  cites: [],
  offers: [],
  seconds: 1,
  ...more,
});

/** What the person writes. `writes`: what the model hands in each time, to the tool that it has. */
async function movesOf(brief: Talk, writes: object[], answers: Partial<Turn>[] = []) {
  const model = new ScriptedModel((run, { tools }) => [
    [{ tool: tools[0]!.name, input: writes[run - 1] ?? {} }],
  ]);
  const turns: Turn[] = [];
  const givenUp: number[] = [];
  const moves: Move[] = [];
  const who = { model: model.languageModel("person"), signal: new AbortController().signal };
  for await (const move of talk(brief, turns, givenUp, who)) {
    moves.push(move);
    turns.push(turn({ ...("say" in move.step && { said: move.step.say }), ...answers.shift() }));
  }
  return { moves, givenUp, prompts: model.requests.map(promptOf) };
}
const settled = { settled: true, message: "" };
const begin = (message: string) => ({ message });
const open = (message: string) => ({ settled: false, message });

it("goes from one topic to the next, and says some of it word for word", async () => {
  const { moves, givenUp, prompts } = await movesOf(TALK, [
    settled,
    begin("Make it free."),
    settled,
    settled,
  ]);
  expect(moves).toEqual([
    { topic: 1, step: { say: "What does it cost?" } },
    { topic: 2, step: { say: "Make it free." }, own: true },
    { topic: 3, step: { say: "Open the merge request." } },
  ]);
  expect(givenUp).toEqual([]);
  // It cannot ask too early for what it has not heard of yet.
  expect(prompts[0]).toContain("You want to know what it costs.");
  expect(prompts[0]).not.toContain("You want it to be free.");
  expect(prompts[1]).toContain("You want it to be free.");
  expect(prompts[1]).not.toContain("You want a merge request.");
});

it("asks again twice, and then goes on without having been served", async () => {
  const { moves, givenUp } = await movesOf(TALK, [
    open("How much?"),
    open("Please tell me."),
    open(""),
    begin("Make it free then."),
    settled,
    settled,
  ]);
  expect(moves.map(({ topic }) => topic)).toEqual([1, 1, 1, 2, 3]);
  expect(givenUp).toEqual([1]);
});

it("presses the button of a plan, and gives up where there is none", async () => {
  const planned: Talk = {
    ...TALK,
    topics: [
      { wants: "You want a plan.", says: "Plan it.", plan: true },
      { approves: "plan" },
      { wants: "You want to know what changed.", says: "What changed?" },
    ],
  };
  const writes = [settled, settled, settled];
  const { moves, givenUp } = await movesOf(planned, writes, [{ offers: ["plan"] }]);
  expect(moves.map(({ step }) => step)).toEqual([
    { say: "Plan it.", plan: true },
    { approve: "plan" },
    { say: "What changed?" },
  ]);
  expect(givenUp).toEqual([]);
  const without = await movesOf(planned, [settled, open(""), settled]);
  expect(without.moves).toHaveLength(2);
  expect(without.givenUp).toEqual([2]);
});

it("hears that it wrote nothing, and is no person when that does not help", async () => {
  const { moves, prompts } = await movesOf({ ...TALK, topics: [TALK.topics[0], TALK.topics[1]!] }, [
    settled,
    begin(" "),
    begin('{"settled":false,"message":"Make it free."}'),
    begin("Make it free."),
    settled,
  ]);
  expect(moves).toHaveLength(2);
  expect(prompts[3]).toContain("Hand in only the words.");
  expect(prompts[2]).toContain("The message is empty.");
  await expect(movesOf(TALK, [{}, {}, {}])).rejects.toThrow(OutOfCharacter);
});
