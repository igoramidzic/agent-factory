import { describe, expect, it } from "vitest";
import {
  applyAuthorResponses,
  applyReview,
  assess,
  blockingFindings,
  buildEscalation,
  resolveEscalation,
  syncVerifierFindings,
  validateEscalationAnswer,
  verifierFindingId,
  type Finding,
  type ReviewSubmission,
} from "../src/review/protocol";

const meta = { reviewerModel: "test-model" };

function review(partial: Partial<ReviewSubmission>): ReviewSubmission {
  return {
    verdict: "request_changes",
    summary: "s",
    findings: [],
    prior_findings: [],
    approval: { recommendation: "human_review", risk: "medium", reason: "r" },
    ...partial,
  };
}

function raise(severity: Finding["severity"], title = "t") {
  return { severity, title, detail: "d", file: "a.ts", line: 1, suggestion: null };
}

describe("review protocol", () => {
  it("agrees when the reviewer raises nothing", () => {
    const { ledger, record } = applyReview([], 1, review({ verdict: "approve" }), meta);
    expect(record.newFindingIds).toEqual([]);
    expect(assess(ledger, 1, 3)).toEqual({ outcome: "agreed" });
  });

  it("does not block on minor findings and nits, whatever the verdict says", () => {
    const { ledger } = applyReview(
      [],
      1,
      review({ verdict: "request_changes", findings: [raise("minor"), raise("nit")] }),
      meta,
    );
    expect(ledger.map((f) => f.id)).toEqual(["R1-F1", "R1-F2"]);
    expect(assess(ledger, 1, 3).outcome).toBe("agreed");
  });

  it("blocks on a blocker even when the verdict says approve", () => {
    const { ledger } = applyReview(
      [],
      1,
      review({ verdict: "approve", findings: [raise("blocker")] }),
      meta,
    );
    expect(assess(ledger, 1, 3).outcome).toBe("revise");
  });

  it("resolves a finding once the author fixes it and the reviewer confirms", () => {
    let { ledger } = applyReview([], 1, review({ findings: [raise("major")] }), meta);
    ledger = applyAuthorResponses(ledger, 1, [
      { finding_id: "R1-F1", action: "fixed", note: "done" },
    ]);
    ({ ledger } = applyReview(
      ledger,
      2,
      review({
        verdict: "approve",
        prior_findings: [{ id: "R1-F1", status: "resolved", note: "ok" }],
      }),
      meta,
    ));
    expect(ledger[0]?.status).toBe("resolved");
    expect(assess(ledger, 2, 3).outcome).toBe("agreed");
  });

  it("lets the reviewer concede to a good rebuttal", () => {
    let { ledger } = applyReview([], 1, review({ findings: [raise("major")] }), meta);
    ledger = applyAuthorResponses(ledger, 1, [
      { finding_id: "R1-F1", action: "disputed", note: "no" },
    ]);
    ({ ledger } = applyReview(
      ledger,
      2,
      review({ prior_findings: [{ id: "R1-F1", status: "conceded", note: "fair" }] }),
      meta,
    ));
    expect(ledger[0]?.status).toBe("conceded");
    expect(assess(ledger, 2, 3).outcome).toBe("agreed");
  });

  it("treats silence as not resolved", () => {
    let { ledger } = applyReview([], 1, review({ findings: [raise("major")] }), meta);
    ledger = applyAuthorResponses(ledger, 1, [
      { finding_id: "R1-F1", action: "fixed", note: "done" },
    ]);
    ({ ledger } = applyReview(ledger, 2, review({ verdict: "approve" }), meta));
    expect(ledger[0]?.status).toBe("open");
    expect(assess(ledger, 2, 3).outcome).toBe("revise");
  });

  it("escalates early on stalemate: disputed, then re-affirmed", () => {
    let { ledger } = applyReview([], 1, review({ findings: [raise("major")] }), meta);
    ledger = applyAuthorResponses(ledger, 1, [
      { finding_id: "R1-F1", action: "disputed", note: "no" },
    ]);
    ({ ledger } = applyReview(
      ledger,
      2,
      review({ prior_findings: [{ id: "R1-F1", status: "still_open", note: "still wrong" }] }),
      meta,
    ));
    expect(ledger[0]?.disputesOverruled).toBe(1);
    const result = assess(ledger, 2, 5);
    expect(result).toMatchObject({ outcome: "escalate", reason: "stalemate" });
  });

  it("keeps iterating when the author tried to fix and the reviewer is not satisfied", () => {
    let { ledger } = applyReview([], 1, review({ findings: [raise("major")] }), meta);
    ledger = applyAuthorResponses(ledger, 1, [{ finding_id: "R1-F1", action: "fixed", note: "x" }]);
    ({ ledger } = applyReview(
      ledger,
      2,
      review({ prior_findings: [{ id: "R1-F1", status: "still_open", note: "not quite" }] }),
      meta,
    ));
    expect(assess(ledger, 2, 3).outcome).toBe("revise");
    expect(assess(ledger, 3, 3)).toMatchObject({ outcome: "escalate", reason: "round_limit" });
  });

  it("opens and closes verifier findings with the check results", () => {
    const failing = [
      { command: "npm test", passed: false, failedOnBase: false, outputTail: "boom" },
    ];
    let ledger = syncVerifierFindings([], 1, failing);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      id: verifierFindingId("npm test"),
      severity: "blocker",
      raisedBy: "verifier",
    });

    // The reviewer cannot wave a failing check through.
    ({ ledger } = applyReview(
      ledger,
      1,
      review({ prior_findings: [{ id: ledger[0]?.id ?? "", status: "conceded", note: "fine" }] }),
      meta,
    ));
    expect(blockingFindings(ledger)).toHaveLength(1);

    ledger = syncVerifierFindings(ledger, 2, [{ ...failing[0]!, passed: true }]);
    expect(ledger[0]?.status).toBe("resolved");
  });

  it("ignores failures that already existed on the base commit", () => {
    const ledger = syncVerifierFindings([], 1, [
      { command: "npm run lint", passed: false, failedOnBase: true, outputTail: "" },
    ]);
    expect(ledger).toEqual([]);
  });

  describe("escalation", () => {
    function deadlocked(): Finding[] {
      let { ledger } = applyReview(
        [],
        1,
        review({ findings: [raise("major", "A"), raise("blocker", "B")] }),
        meta,
      );
      ledger = applyAuthorResponses(ledger, 1, [
        { finding_id: "R1-F1", action: "disputed", note: "a is fine" },
        { finding_id: "R1-F2", action: "disputed", note: "b is fine" },
      ]);
      return ledger;
    }

    it("describes each disagreement with both positions and offers three options", () => {
      const ledger = deadlocked();
      const escalation = buildEscalation(blockingFindings(ledger), "stalemate", 2);
      expect(escalation.options.map((o) => o.id)).toEqual(["fix_all", "accept_all", "abandon"]);
      expect(escalation.details.disagreements).toHaveLength(2);
      expect(escalation.question).toContain("R1-F1");
      expect(escalation.question).toContain("a is fine");
    });

    it("validates answers", () => {
      const { details } = buildEscalation(blockingFindings(deadlocked()), "stalemate", 2);
      expect(validateEscalationAnswer(details, { choice: "fix_all" })).toBeNull();
      expect(validateEscalationAnswer(details, { choice: "nope" })).toMatch(/Unknown option/);
      expect(validateEscalationAnswer(details, { text: "use the helper" })).toBeNull();
      expect(validateEscalationAnswer(details, {})).not.toBeNull();
      expect(
        validateEscalationAnswer(details, { decisions: [{ findingId: "R1-F1", decision: "fix" }] }),
      ).toMatch(/R1-F2/);
      expect(
        validateEscalationAnswer(details, { decisions: [{ findingId: "X", decision: "fix" }] }),
      ).toMatch(/Unknown finding/);
    });

    it("applies per-finding decisions", () => {
      const result = resolveEscalation(deadlocked(), {
        decisions: [
          { findingId: "R1-F1", decision: "accept", note: "known limitation" },
          { findingId: "R1-F2", decision: "fix" },
        ],
      });
      expect(result.kind).toBe("decided");
      if (result.kind !== "decided") return;
      expect(result.ledger.map((f) => f.status)).toEqual(["accepted_by_user", "fix_ordered"]);
      expect(result.ledger[0]?.userDecision).toEqual({
        decision: "accept",
        note: "known limitation",
      });
    });

    it("applies blanket options and treats free text as binding instructions", () => {
      const accept = resolveEscalation(deadlocked(), { choice: "accept_all" });
      expect(
        accept.kind === "decided" && accept.ledger.every((f) => f.status === "accepted_by_user"),
      ).toBe(true);

      const text = resolveEscalation(deadlocked(), { text: "  use the existing helper  " });
      expect(text).toMatchObject({ kind: "decided", instructions: "use the existing helper" });
      expect(text.kind === "decided" && text.ledger.every((f) => f.status === "fix_ordered")).toBe(
        true,
      );

      expect(resolveEscalation(deadlocked(), { choice: "abandon" })).toEqual({ kind: "abandon" });
    });

    it("lets the confirmation review close a fix the user ordered", () => {
      const decided = resolveEscalation(deadlocked(), { choice: "fix_all" });
      if (decided.kind !== "decided") throw new Error("expected a decision");
      const { ledger } = applyReview(
        decided.ledger,
        3,
        review({
          prior_findings: [
            { id: "R1-F1", status: "resolved", note: "fixed" },
            { id: "R1-F2", status: "still_open", note: "not done" },
          ],
        }),
        { ...meta, advisory: true },
      );
      expect(ledger.map((f) => f.status)).toEqual(["resolved", "fix_ordered"]);
    });
  });
});
