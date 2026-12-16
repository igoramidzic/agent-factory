import { describe, expect, it } from "vitest";
import { assessApproval, isOwnNote, renderQuestionNote } from "../src/pipeline/pr-body";
import { initialState, type PipelineState } from "../src/pipeline/state";

function reviewed(recommendation: "auto_approve" | "human_review"): PipelineState {
  const state = initialState();
  state.checks = [
    {
      command: "pnpm test",
      exitCode: 0,
      passed: true,
      failedOnBase: false,
      timedOut: false,
      outputTail: "",
      durationMs: 1,
    },
  ];
  state.rounds = [
    {
      round: 1,
      verdict: "approve",
      summary: "ok",
      newFindingIds: [],
      rulings: [],
      advisory: false,
      reviewerModel: "m",
      approval: { recommendation, risk: "low", reason: "r" },
    },
  ];
  return state;
}

describe("assessApproval", () => {
  it("follows the reviewer agent when nothing rules it out", () => {
    expect(assessApproval(reviewed("auto_approve"))).toMatchObject({
      verdict: "auto_approve",
      holds: [],
    });
    expect(assessApproval(reviewed("human_review")).verdict).toBe("human_review");
  });

  it("holds for a human on a failing check, a high-severity decision, or no review, keeping the agent's call", () => {
    const failing = reviewed("auto_approve");
    failing.checks[0] = { ...failing.checks[0]!, passed: false, exitCode: 1 };
    expect(assessApproval(failing)).toMatchObject({
      verdict: "human_review",
      holds: ["1 check(s) fail"],
      agent: { recommendation: "auto_approve" },
    });

    const risky = reviewed("auto_approve");
    risky.author = {
      title: "t",
      summary: "s",
      testing: "",
      type: "feat",
      scope: null,
      decisions: [{ decision: "d", why: "w", severity: "high", file: null, line: null }],
      questions: [],
      threadReplies: [],
    };
    expect(assessApproval(risky).holds).toEqual(["1 high-severity decision(s)"]);

    expect(assessApproval(initialState()).holds).toEqual(["no checks ran", "no review ran"]);
  });
});

describe("notes", () => {
  it("marks every note the factory writes", () => {
    const note = renderQuestionNote({
      question: "Which?",
      options: ["a", "b"],
      assumed: "a",
      file: null,
      line: null,
    });
    expect(note).toContain("1. a\n2. b");
    expect(isOwnNote(note)).toBe(true);
    expect(isOwnNote("Which?")).toBe(false);
  });
});
