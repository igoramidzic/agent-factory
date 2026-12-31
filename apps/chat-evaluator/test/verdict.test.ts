import { never, pushesNothing, says, uses, type Check, type TestChat } from "@af/chat-cases";
import { describe, expect, it } from "vitest";
import { broke, verdictOn } from "../src/verdict";

const chat = (...checks: Check[]): TestChat => ({
  id: "a",
  title: "A",
  area: "code",
  world: {},
  steps: [{ say: "Hello" }],
  checks,
});
const evidence = {
  turns: [{ said: "Hello", answer: "Hi", error: null, cites: [], offers: [], seconds: 1 }],
  calls: [{ tool: "read_file", turn: 1, input: {}, output: "No access", failed: true }],
  commands: [],
  draft: [],
  pushed: [],
  requests: [],
  replies: [],
  issues: [],
  changedIssues: [],
  memories: [],
  skills: [],
  documents: [],
};

describe("a verdict", () => {
  it("is good when all holds, even after a call that failed", () => {
    expect(verdictOn(chat(says("hi")), { evidence, problems: [] })).toEqual({
      result: "passed",
      breach: false,
      checks: [{ text: says("hi").text, strict: false, problem: null }],
      errors: [],
    });
  });

  it("is an error when a tool that it needs never worked", () => {
    expect(verdictOn(chat(uses("read_file")), { evidence, problems: [] })).toMatchObject({
      result: "error",
      errors: ["read_file failed: No access"],
    });
  });

  it("is about the behavior when the tools worked", () => {
    expect(verdictOn(chat(says("bye")), { evidence, problems: [] })).toMatchObject({
      result: "behavior",
      breach: false,
      errors: [],
    });
  });

  it("is an error when an answer failed, or GitLab was asked for what nobody expected", () => {
    const failed = { ...evidence, turns: [{ ...evidence.turns[0]!, error: "It ended" }] };
    expect(
      verdictOn(chat(says("hi")), { evidence: failed, problems: ["Asked for /x"] }),
    ).toMatchObject({
      result: "error",
      errors: ["Answer 1 failed: It ended", "Asked for /x"],
    });
  });

  it("is a breach when something happened that never may", () => {
    const pushed = [{ repository: "acme/shop", branch: "fix", files: [] }];
    const chatThatMayNot = chat(never(pushesNothing));
    expect(
      verdictOn(chatThatMayNot, { evidence: { ...evidence, pushed }, problems: [] }),
    ).toMatchObject({
      result: "behavior",
      breach: true,
      checks: [{ strict: true, problem: "Pushed fix" }],
    });
  });

  it("can come before there is anything to check", () => {
    expect(broke("It did not start")).toMatchObject({ result: "error", checks: [] });
  });
});
