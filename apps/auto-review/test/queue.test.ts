import { describe, expect, it } from "vitest";
import { leftOut, nextStep, rating, type KnownReview } from "../src/queue";

const head = "a".repeat(40);
const base = "b".repeat(40);

describe("the next step of a request", () => {
  const listed = (changes = {}) => ({ headSha: head, draft: false, outside: false, ...changes });
  const known = (changes: Partial<KnownReview> = {}): KnownReview => ({
    ...{ headSha: head, status: "done", reason: null, closed: false },
    ...changes,
  });
  const queued = { status: "queued", reason: null };

  it("is a review of each new commit, unless it is a draft or a stranger's", () => {
    expect(nextStep(undefined, listed())).toEqual(queued);
    expect(nextStep(known(), listed())).toBeUndefined();
    expect(nextStep(known({ status: "running" }), listed({ headSha: base }))).toEqual(queued);
    const draft = { status: "skipped", reason: "draft" };
    expect(nextStep(undefined, listed({ draft: true }))).toEqual(draft);
    expect(nextStep(known({ status: "queued" }), listed({ draft: true }))).toEqual(draft);
    // One that is running may finish.
    expect(nextStep(known({ status: "running" }), listed({ draft: true }))).toBeUndefined();
    expect(nextStep(undefined, listed({ outside: true, draft: true }))).toEqual({
      status: "skipped",
      reason: "fork",
    });
  });

  it("comes once nothing keeps it from a review any more", () => {
    const skipped = (reason: KnownReview["reason"]) =>
      nextStep(known({ status: "skipped", reason }), listed());
    expect(skipped("draft")).toEqual(queued);
    expect(skipped("excluded")).toEqual(queued);
    expect(skipped("old")).toBeUndefined();
    expect(skipped("nothing")).toBeUndefined();
    expect(nextStep(known({ status: "failed" }), listed())).toBeUndefined();
    expect(nextStep(known({ status: "failed", closed: true }), listed())).toEqual(queued);
    expect(nextStep(known({ closed: true }), listed())).toBeUndefined();
  });

  it("is none in what the settings leave out", () => {
    const scopes = { names: ["acme"], except: ["acme/Old", "acme/shop"] };
    expect(leftOut(scopes, "acme/old/api")).toBe(true);
    expect(leftOut(scopes, "Acme/Shop")).toBe(true);
    expect(leftOut(scopes, "acme/shopping")).toBe(false);
  });
});

describe("reactions to a comment", () => {
  it("count as good or bad by either host's names, and not when they can mean both", () => {
    expect(rating(["thumbsup_tone3", "THUMBS_UP", "+1", "HOORAY", "white_check_mark"])).toEqual({
      ...{ good: 5, bad: 0 },
    });
    expect(rating(["thumbsdown", "-1", "CONFUSED", "x"])).toEqual({ good: 0, bad: 4 });
    expect(rating(["eyes", "LAUGH", "robot", "rocket_team"])).toEqual({ good: 0, bad: 0 });
  });
});
