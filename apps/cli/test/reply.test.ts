import { describe, expect, it } from "vitest";
import { lineToReplyArgs, parseReply, parseReplyLine } from "../src/reply";
import { escalation, repoQuestion } from "./fixtures";

const request = (result: ReturnType<typeof parseReply>) => {
  if (!result.ok) throw new Error(result.error);
  return result.request;
};

describe("parseReply", () => {
  it("maps an option number to its id", () => {
    expect(request(parseReply(repoQuestion, { answer: ["2"] }))).toEqual({
      inputId: "in-1",
      choice: "PAY/billing",
    });
  });

  it("accepts an option id, case-insensitively", () => {
    expect(request(parseReply(repoQuestion, { answer: ["pay/ledger-api"] })).choice).toBe(
      "PAY/ledger-api",
    );
  });

  it("treats anything else as free text, joining words", () => {
    expect(request(parseReply(repoQuestion, { answer: ["Acme/other", "repo"] }))).toEqual({
      inputId: "in-1",
      text: "Acme/other repo",
    });
  });

  it("rejects an out-of-range number instead of sending it as text", () => {
    const result = parseReply(repoQuestion, { answer: ["9"] });
    expect(result).toEqual({ ok: false, error: "Option 9 does not exist; choose 1-2." });
  });

  it("builds per-finding decisions, matching ids case-insensitively", () => {
    const req = request(
      parseReply(escalation, {
        answer: [],
        fix: "R1-F1,R2-F1",
        accept: "v-abc",
        note: "be careful",
      }),
    );
    expect(req.decisions).toEqual([
      { findingId: "R1-F1", decision: "fix" },
      { findingId: "R2-F1", decision: "fix" },
      { findingId: "V-abc", decision: "accept" },
    ]);
    expect(req.text).toBe("be careful");
  });

  it("flags unknown, ambiguous, and missing findings", () => {
    expect(parseReply(escalation, { answer: [], fix: "nope" })).toMatchObject({ ok: false });
    // F1 matches both R1-F1 and R2-F1.
    const ambiguous = parseReply(escalation, { answer: [], fix: "F1", accept: "R2-F1,V-abc" });
    expect(ambiguous).toMatchObject({ ok: false });
    const missing = parseReply(escalation, { answer: [], fix: "R1-F1" });
    expect(missing).toMatchObject({ ok: false });
    expect(!missing.ok && missing.error).toContain("R2-F1, V-abc");
  });

  it("supports --fix-all, --accept-all, --abandon, and a note", () => {
    expect(request(parseReply(escalation, { answer: [], fixAll: true })).choice).toBe("fix_all");
    expect(request(parseReply(escalation, { answer: [], acceptAll: true })).choice).toBe(
      "accept_all",
    );
    expect(
      request(parseReply(escalation, { answer: [], abandon: true, note: "wrong approach" })),
    ).toEqual({ inputId: "in-2", choice: "abandon", text: "wrong approach" });
    expect(parseReply(repoQuestion, { answer: [], fixAll: true })).toMatchObject({ ok: false });
  });

  it("rejects mixing answer styles and decisions on non-escalations", () => {
    expect(parseReply(escalation, { answer: ["1"], fixAll: true })).toMatchObject({ ok: false });
    expect(parseReply(repoQuestion, { answer: [], fix: "F1" })).toMatchObject({ ok: false });
  });

  it("uses a lone --note as text", () => {
    expect(request(parseReply(escalation, { answer: [], note: "just ship it" })).text).toBe(
      "just ship it",
    );
    expect(parseReply(escalation, { answer: [] })).toMatchObject({ ok: false });
  });
});

describe("lineToReplyArgs", () => {
  it("parses interactive decision lines", () => {
    expect(lineToReplyArgs("fix R1-F1,R2-F1 accept V-abc")).toEqual({
      answer: [],
      fix: "R1-F1,R2-F1",
      accept: "V-abc",
    });
    expect(lineToReplyArgs("  2 ")).toEqual({ answer: ["2"] });
  });
});

describe("short finding ids", () => {
  it("resolves a unique suffix such as V-abc via its own id and F1 only when unambiguous", () => {
    const single = {
      ...escalation,
      details: { reason: "round_limit", round: 1, disagreements: [{ findingId: "R1-F1" }] },
    };
    const result = parseReply(single, { answer: [], fix: "f1" });
    expect(result.ok && result.request.decisions).toEqual([
      { findingId: "R1-F1", decision: "fix" },
    ]);
  });
});

describe("parseReplyLine", () => {
  it("parses inline flags like the af reply options", () => {
    const parsed = parseReplyLine(escalation, '--fix-all --note "do it carefully"');
    expect(parsed).toEqual({
      ok: true,
      request: { inputId: "in-2", choice: "fix_all", text: "do it carefully" },
    });
  });

  it("falls back to numbers, free text and the short fix/accept form", () => {
    expect(parseReplyLine(repoQuestion, "2")).toEqual({
      ok: true,
      request: { inputId: "in-1", choice: "PAY/billing" },
    });
    expect(parseReplyLine(repoQuestion, "PAY/other")).toEqual({
      ok: true,
      request: { inputId: "in-1", text: "PAY/other" },
    });
    const short = parseReplyLine(escalation, "fix R1-F1 accept R2-F1 V-abc");
    expect(short.ok).toBe(true);
  });

  it("rejects unknown flags, missing values and unbalanced quotes", () => {
    expect(parseReplyLine(escalation, "--bogus")).toMatchObject({ ok: false });
    expect(parseReplyLine(escalation, "--fix")).toMatchObject({ ok: false });
    expect(parseReplyLine(escalation, '--note "oops')).toMatchObject({ ok: false });
  });
});
