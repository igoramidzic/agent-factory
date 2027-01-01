import { describe, expect, it } from "vitest";
import { chatStatusOf, reviewStatusOf } from "../src/web/lib/evaluations/latest";
import { ago, HOUR } from "./answers";
import { chatRef, latestChats, savedChatReport } from "./chat-answers";
import { evaluationRef, latestReviews, OPUS } from "./evaluation-answers";

const plain = (text: string) => text.replaceAll("\u00a0", " ");

describe("whether the latest instructions of auto review were evaluated", () => {
  const status = (more: Parameters<typeof latestReviews>[0]) => {
    const { word, title, text, changes, action } = reviewStatusOf(latestReviews(more));
    return { label: word.label, title, text: plain(text), changes, action };
  };

  it("is so once there is a report on them", () => {
    expect(status({})).toEqual({
      label: "Evaluated",
      title: "The latest instructions of auto review have been evaluated",
      text: "Claude Sonnet 5.6 (low) reviewed all 59 test pull requests with them.",
      changes: [],
      action: { label: "Open the report", to: "/reviews/evaluations/reports/p1" },
    });
  });

  it("says that a report is missing, and that another model is in use", () => {
    expect(
      status({
        state: "evaluated",
        report: null,
        sameModel: false,
        inUse: { ...OPUS, instructions: "r2" },
      }),
    ).toMatchObject({
      label: "Evaluated",
      text: "Claude Sonnet 5.6 (low) reviewed all 59 test pull requests with them. Real requests are reviewed by Claude Opus 5.6 (low), which was not tried with them. There is no report on it yet.",
      action: { label: "Make a report", to: "/reviews/evaluations/reports/new?of=e1" },
    });
  });

  it("is only so in part if few pull requests were reviewed", () => {
    expect(status({ covered: { count: 10, of: 59 } })).toMatchObject({
      label: "Evaluated in part",
      title: "The latest instructions of auto review have only been evaluated in part",
      text: "Claude Sonnet 5.6 (low) reviewed 10 of 59 test pull requests with them.",
    });
  });

  it("is not so once they changed, with what is new", () => {
    const changed = { state: "changed", evaluation: null, report: null, before: "r1" } as const;
    expect(
      status({
        ...changed,
        changes: [
          { change: "changed", kind: "prompt", name: "Names", lines: { added: 3, removed: 1 } },
        ],
      }),
    ).toMatchObject({
      label: "Not evaluated",
      text: "1 part of what the reviewer is told changed since the last evaluation.",
      changes: [expect.stringContaining("Names")],
      action: { label: "Evaluate them", to: "/reviews/evaluations/new" },
    });
    expect(status({ ...changed, changes: null }).text).toBe(
      "What the reviewer is told changed since the last evaluation.",
    );
    expect(status({ ...changed, before: null }).text).toMatch(/^No evaluation of auto review/);
  });

  it("is being done, or was stopped", () => {
    const evaluation = evaluationRef({ finished: false });
    const action = { label: "Go to the evaluation", to: "/reviews/evaluations/e1" };
    expect(status({ state: "running", evaluation })).toMatchObject({
      label: "Running",
      text: "“A first look” is trying them.",
      action,
    });
    expect(status({ state: "stopped", evaluation })).toMatchObject({
      label: "Not over",
      text: "“A first look” stopped before its last review. It can go on.",
      action,
    });
  });

  it("is not known before auto review has said what it uses", () => {
    expect(status({ state: "unknown", inUse: null, evaluation: null, report: null })).toMatchObject(
      { label: "Not known", action: null },
    );
  });
});

describe("whether the latest changes to the chats were evaluated", () => {
  const status = (more: Parameters<typeof latestChats>[0]) => {
    const { word, title, text, changes, action } = chatStatusOf(latestChats(more));
    return { label: word.label, title, text: plain(text), changes, action };
  };

  it("is so once there is a report on them", () => {
    expect(status({ report: savedChatReport({ id: "p4" }) })).toEqual({
      label: "Evaluated",
      title: "The latest changes to the chats have been evaluated",
      text: "Gemini 4 Hydrogen held all 57 short and all 14 long test chats with them.",
      changes: [],
      action: { label: "Open the report", to: "/chats/evaluations/reports/p4" },
    });
    expect(status({ state: "evaluated", report: null })).toMatchObject({
      text: expect.stringMatching(/There is no report on it yet\.$/) as string,
      action: { label: "Make a report", to: "/chats/evaluations/reports/new?of=r1" },
    });
  });

  it("is only so in part without the long ones", () => {
    expect(
      status({ covered: { short: { count: 57, of: 57 }, long: { count: 0, of: 14 } } }),
    ).toMatchObject({
      label: "Evaluated in part",
      text: "Gemini 4 Hydrogen held all 57 short and 0 of 14 long test chats with them.",
    });
  });

  it("is not so once the code changed, with the commits and files that are new", () => {
    const changed = {
      state: "changed",
      evaluation: null,
      report: null,
      before: chatRef({ createdAt: "2026-12-30T12:00:00.000Z" }),
    } as const;
    const commits = [{ id: "0123456789abcdef", subject: "fix: a price", at: ago(HOUR) }];
    const both = status({ ...changed, commits, uncommitted: ["packages/core/src/a.ts"] });
    expect(both).toMatchObject({
      label: "Not evaluated",
      changes: ["fix: a price `01234567`", "No commit yet: `packages/core/src/a.ts`"],
      action: { label: "Evaluate them", to: "/chats/evaluations/new" },
    });
    expect(both.text).toMatch(
      /^1 commit and 1 file without a commit changed the code that the chats run on since the evaluation of 30 Dec/,
    );
    expect(status(changed).text).toMatch(/^The code that the chats run on is not the same as in/);
    expect(status({ ...changed, before: null }).text).toMatch(/^No evaluation of the chats/);
  });

  it("is being done, was stopped, or is not known", () => {
    const evaluation = chatRef({ finished: false });
    expect(status({ state: "running", evaluation }).text).toBe(
      "“Before the change” is trying them.",
    );
    expect(status({ state: "stopped", evaluation })).toMatchObject({
      text: "“Before the change” stopped before its last test chat. It can go on.",
      action: { label: "Go to the evaluation", to: "/chats/evaluations/r1" },
    });
    expect(status({ state: "unknown", evaluation: null, report: null })).toMatchObject({
      label: "Not known",
      text: expect.stringMatching(/source code of the app is not here/) as string,
      action: null,
    });
  });
});
