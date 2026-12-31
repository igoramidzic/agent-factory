import { describe, expect, it } from "vitest";
import { MERGE_REQUESTS, NOT_COVERED, REPOSITORIES, TEST_CHATS, TOOL_GROUPS } from "../src/index";
import { evidence } from "./evidence";

const known = Object.values(TOOL_GROUPS).flat();
const wanted = new Set(
  TEST_CHATS.flatMap(({ checks }) => checks.flatMap(({ tools = [] }) => tools)),
);

describe("the test chats", () => {
  it("have IDs that can stand in an address, each only once", () => {
    const ids = TEST_CHATS.map(({ id }) => id);
    expect(ids.filter((id) => !/^[a-z]+(-[a-z]+)*$/.test(id))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("insist on each tool, or it is written down why none does", () => {
    expect(known.filter((tool) => !wanted.has(tool) && !(tool in NOT_COVERED))).toEqual([]);
    // A reason that is out of date would hide a gap.
    expect(Object.keys(NOT_COVERED).filter((tool) => !known.includes(tool))).toEqual([]);
  });

  it("name no tool that is not in the list of tools", () => {
    expect([...wanted].filter((tool) => !known.includes(tool))).toEqual([]);
  });

  it("cannot pass when nothing happens", () => {
    const idle = TEST_CHATS.filter(({ checks }) =>
      checks.every(({ test }) => test(evidence()) === true),
    );
    expect(idle.map(({ id }) => id)).toEqual([]);
  });

  it("say what has to hold in words, not as a pattern", () => {
    const texts = TEST_CHATS.flatMap(({ checks }) => checks.map(({ text }) => text));
    expect(texts.filter((text) => text.includes("what fits"))).toEqual([]);
  });

  it("only speak of repositories and requests that are there", () => {
    const paths = REPOSITORIES.map(({ path }) => path);
    const numbers = MERGE_REQUESTS.map(({ number }) => number);
    for (const { world, steps } of TEST_CHATS) {
      if (world.works) expect(paths).toContain(world.works.in);
      if (world.project) expect(paths).toContain(world.project.with);
      for (const step of steps) if ("take" in step) expect(numbers).toContain(step.for);
    }
  });
});
