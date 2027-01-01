// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { doingNow, spanOf, stretchesOf } from "../src/web/lib/chat-evaluations/doing";
import { gistOf, seenAt, type LookMoment } from "../src/web/lib/chat-evaluations/moments";
import { finderIn, rangeOf } from "../src/web/lib/chat-evaluations/quotes";
import { ratedOf } from "../src/web/lib/chat-evaluations/rated";
import { answer, call, chatTrial, look, person, step } from "./chat-answers";

describe("what goes on right now", () => {
  it.each([
    [[], null],
    [[person({ seconds: null })], { who: "person", text: "Decides what to write" }],
    [[person()], { who: "agent", text: "Thinks" }],
    [
      [person(), { kind: "writing", id: "w", at: 0, seconds: null, turn: 1, text: "It" } as const],
      { who: "agent", text: "Writes" },
    ],
    [
      [person(), call({ seconds: null, agent: "Reader" }), call({ tool: "edit_files" })],
      { who: "agent", text: "Reader uses read_file" },
    ],
    [[person(), answer()], { who: "agent", text: "Has answered", busy: false }],
    [[person({ leaves: true })], { who: "judge", text: "Reads the chat" }],
    [[answer(), look()], { who: "judge", text: "Grades" }],
    [[answer(), look({ look: 2 })], { who: "judge", text: "Looks again" }],
  ])("is told from what happened last (%#)", (moments, expected) => {
    if (expected) expect(doingNow(moments)).toMatchObject(expected);
    else expect(doingNow(moments)).toBeNull();
  });
});

describe("a look of the judge", () => {
  const rated = (...looks: LookMoment[]) => {
    const { requirement: text } = look();
    const test = { ...chatTrial().test, judged: [{ text, guide: "", quality: null }] };
    return ratedOf({ test, grades: [], moments: looks, status: "running" })[0]!;
  };
  const first = look({ verdict: "missed", seconds: 1 });
  it("counts as missed only when a second one says so too", () => {
    expect(rated()).toMatchObject({ verdict: null, word: { label: "Waits" } });
    expect(rated(look())).toMatchObject({ verdict: null, word: { label: "Looks" } });
    expect(rated(first).word.label).toBe("Looks again");
    expect(rated(first, look({ look: 2, verdict: "missed" })).verdict).toBe("missed");
    expect(rated(first, look({ look: 2, verdict: "met" })).verdict).toBe("unclear");
    expect(rated(look({ verdict: "met" })).verdict).toBe("met");
  });
});

it("shows when each was busy, on one time", () => {
  const moments = [
    person({ at: 1000, by: "test" }),
    step({ at: 1000, seconds: 2 }),
    step({ id: "check", at: 2000, seconds: 1, check: "Asks" }),
    call({ at: 3000, seconds: 1, failed: true }),
    call({ id: "runs", at: 4000, seconds: null }),
    person({ turn: 2, at: 5000, seconds: 1 }),
    look({ at: 6000, seconds: 1, verdict: "missed" }),
  ];
  expect(spanOf(moments, 9000)).toEqual({ from: 1000, to: 9000 });
  expect(stretchesOf(moments, "agent").map(({ look, to }) => [look, to])).toEqual([
    ["model", 3000],
    ["tool", 3000],
    ["bad", 4000],
    ["tool", null],
  ]);
  // What the test itself says takes nobody any time.
  expect(stretchesOf(moments, "person")).toHaveLength(1);
  expect(stretchesOf(moments, "judge")).toMatchObject([{ look: "bad" }]);
  expect(spanOf([person()], 9000)).toBeNull();
});

it("finds what the judge quotes, first in the answers", () => {
  const find = finderIn([
    person({ text: "Is it 4.95?" }),
    call({ input: { edits: [{ new_text: "free from 75\nor more" }] }, output: "Changed" }),
    answer({ text: "It costs **4.95** dollars." }),
  ]);
  expect(find("costs 4.95 dollars")).toBe("answer 1");
  expect(find("4.95")).toBe("answer 1");
  expect(find("from 75 or more")).toBe("call read_file");
  expect(find("Something else")).toBeNull();
  expect(find("…")).toBeNull();
});

it("shows a moment without a place of its own in what came next", () => {
  const moments = [person(), step({ id: "silent", text: "" }), call(), answer()];
  expect(seenAt(moments, "silent")).toBe("call read_file");
  expect(seenAt(moments, "answer 1")).toBe("answer 1");
  expect(seenAt(moments, "gone")).toBeNull();
});

it("marks the words of a quote, whatever stands between them", () => {
  const place = document.createElement("div");
  place.innerHTML = "<p>It costs <strong>4.95</strong> dollars.</p><p>Thanks</p>";
  expect(rangeOf(place, "costs 4.95 dollars")!.toString()).toBe("costs 4.95 dollars");
  expect(rangeOf(place, "costs 5 dollars")).toBeNull();
  expect(rangeOf(place, "…")).toBeNull();
});

it.each([
  [{ recursive: true, path: "src/a.js" }, "src/a.js"],
  [{ project: "acme/shop", number: 7 }, "acme/shop!7"],
  [{ edits: [{ path: "a.js" }, { path: "a.js" }, { path: "b.js" }] }, "a.js, b.js"],
  [{ state: "open", cursor: null }, "open"],
  [{ limit: 5 }, "5"],
  ["not JSON", "not JSON"],
  [{}, ""],
  [null, ""],
])("says what a call is about (%#)", (input, gist) => {
  expect(gistOf(input)).toBe(gist);
});
