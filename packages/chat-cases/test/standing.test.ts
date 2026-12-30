import { describe, expect, it } from "vitest";
import { standingOf, TEST_CHATS, versionOf, type Try } from "../src/index";

const passed: Try = { result: "passed", breach: false };
const missed: Try = { result: "behavior", breach: false };
const broke: Try = { result: "error", breach: false };
const breach: Try = { result: "behavior", breach: true };

describe("how a test chat stands after some tries", () => {
  it.each([
    { tries: [], most: 3, standing: "open" },
    { tries: [passed], most: 3, standing: "works" },
    { tries: [missed], most: 3, standing: "open" },
    { tries: [missed, passed], most: 3, standing: "open" },
    { tries: [missed, passed, passed], most: 3, standing: "unsteady" },
    { tries: [missed, passed, broke], most: 3, standing: "broken" },
    // The third could not change it.
    { tries: [broke, missed], most: 3, standing: "broken" },
    { tries: [missed], most: 1, standing: "broken" },
    { tries: [missed, missed, passed, passed], most: 5, standing: "open" },
    { tries: [missed, missed, passed, passed, passed], most: 5, standing: "unsteady" },
  ])("is $standing after $tries.length of $most", ({ tries, most, standing }) => {
    expect(standingOf(tries, most)).toBe(standing);
  });

  it("is broken at once when something happened that never may", () => {
    expect(standingOf([breach], 5)).toBe("broken");
    expect(standingOf([missed, breach, passed, passed, passed], 5)).toBe("broken");
  });
});

it("has another version once it asks for something else", () => {
  const [test] = TEST_CHATS;
  expect(versionOf({ ...test!, title: "Another name" })).toBe(versionOf(test!));
  expect(versionOf({ ...test!, checks: [] })).not.toBe(versionOf(test!));
});
