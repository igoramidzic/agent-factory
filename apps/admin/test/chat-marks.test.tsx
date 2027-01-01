// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { markOf } from "../src/web/lib/chat-evaluations/marks";
import { going } from "./answers";
import { evaluationDetail, evaluationRow, tally } from "./chat-answers";
import { open, rowOf, said } from "./open";

type Row = Parameters<typeof markOf>[0];
const works: Row["short"] = { tests: 3, tally: tally({ works: 3 }), passed: true };
const unsteady: Row["short"] = {
  tests: 3,
  tally: tally({ works: 2, unsteady: 1 }),
  passed: true,
};
const broken: Row["short"] = { tests: 3, tally: tally({ works: 2, broken: 1 }), passed: false };
const unknown: Row["short"] = { tests: 3, tally: tally({ works: 2, unknown: 1 }), passed: false };
const right = (value: number): Row["long"] => {
  const long = evaluationRow().long!;
  return { ...long, score: { ...long.score!, right: { value, low: 0, high: 100 } } };
};
const mark = (short: Row["short"], long: Row["long"], state: Row["state"] = "finished") =>
  markOf({ state, tries: 1, short, long })?.mark ?? null;

describe("the mark of an evaluation of the chats", () => {
  it("is the worse of its two parts", () => {
    expect(mark(works, right(80))).toBe("pass");
    expect(mark(works, right(79.4))).toBe("partly");
    expect(mark(works, right(50))).toBe("partly");
    expect(mark(works, right(49.4))).toBe("fail");
    expect(mark(unsteady, right(100))).toBe("partly");
    expect(mark(broken, right(100))).toBe("fail");
  });

  it("goes by one part where there is no other", () => {
    expect(mark(works, null)).toBe("pass");
    expect(mark(null, right(60))).toBe("partly");
  });

  it("is only there when the result is known", () => {
    const ungraded = { tests: 2, score: null };
    expect(mark(works, right(100), "running")).toBeNull();
    expect(mark(broken, null, "stopped")).toBeNull();
    expect(mark(unknown, right(100))).toBeNull();
    expect(mark(works, ungraded)).toBeNull();
    // Whatever is missing, it did not pass.
    expect(mark(broken, ungraded)).toBe("fail");
    expect(mark(null, null)).toBeNull();
    // Two of the six tries are there.
    expect(markOf({ state: "finished", tries: 3, short: works, long: right(100) })).toBeNull();
  });

  it("says when some short chats did not fit the machine", () => {
    const left = { tests: 3, tally: tally({ works: 2, skipped: 1 }), passed: true };
    expect(markOf({ state: "finished", tries: 1, short: left, long: null })).toEqual({
      mark: "pass",
      why: "Every short chat that can be held here works.",
    });
  });

  it("is in the list and on its page, with why", async () => {
    const row = { name: "Good one", short: works, long: right(90) };
    const runner = { "/chat-evaluations/runner": { state: "ready", atOnce: 4, said: [] } };
    open("/chats/evaluations", {
      ...runner,
      "/chat-evaluations": going(
        [],
        evaluationRow({ id: "r1", ...row }),
        evaluationRow({ id: "r2", name: "Bad one", short: broken }),
      ),
    });
    await screen.findByRole("link", { name: "Good one" });
    expect(said(rowOf("Good one"))).toContain("Pass");
    expect(said(rowOf("Bad one"))).toContain("Fail");
    cleanup();

    open("/chats/evaluations/r1", {
      ...runner,
      "/chat-evaluations/r1": evaluationDetail(row),
    });
    expect(await screen.findByText("Pass")).toBeTruthy();
    expect(
      screen.getByText("Every short chat works. 90% of the long chats were done right."),
    ).toBeTruthy();
    expect(
      screen.getByText(/To pass, every short chat has to work each time and 80%/),
    ).toBeTruthy();
  });
});
