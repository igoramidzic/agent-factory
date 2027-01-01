// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as answers from "./answers";
import { going, listed } from "./answers";
import {
  chatGrading,
  evaluationRow,
  FAST,
  FAST_NAME,
  gradeRow,
  judgeRow,
  judgesRow,
  SLOW_NAME,
  tally,
} from "./chat-answers";
import { Failure, rowOf, said, section, where } from "./open";
import { visit, button } from "./chat-pages";

describe("the pages of the evaluator of the chats", () => {
  it("are in the sidebar, under one name that is no page itself", async () => {
    visit("/chats/evaluations", { "/chat-evaluations": going([]) });
    const pages = within(await screen.findByRole("navigation", { name: "Pages" }));
    const mine = await pages.findByRole("link", { name: "Evaluations", current: "page" });
    const below = mine.closest("ul")!;
    expect(below.getAttribute("aria-label")).toBe("Evaluator");
    expect(
      within(below)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Evaluations", "/chats/evaluations"],
      ["Reports", "/chats/evaluations/reports"],
      ["Test chats", "/chats/evaluations/tests"],
      ["Grading", "/chats/evaluations/grading"],
    ]);
  });

  it("are still found by links to the test chats before them", async () => {
    visit("/chats/checks/r1", { "/chat-evaluations": going([]) });
    await screen.findByRole("heading", { name: "There is no evaluation yet" });
    expect(where()).toBe("/chats/evaluations");
  });

  it("are not offered where the chats cannot be evaluated", async () => {
    const { user } = visit("/chats", {
      "/app": { ...answers.app, evaluator: false },
      "/chats": new Failure(500, { message: "Not of interest" }),
    });
    await screen.findByRole("link", { name: "Activity" });
    expect(screen.queryByRole("link", { name: "Evaluator" })).toBeNull();
    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(await screen.findByRole("combobox"), "chats");
    expect(await screen.findByRole("option", { name: /Failures/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Test chats/ })).toBeNull();
  });
});

describe("the evaluations of the chats", () => {
  it("say what came out of each", async () => {
    visit("/chats/evaluations", {
      "/chat-evaluations": going(
        [
          evaluationRow({
            id: "r3",
            name: "Going",
            state: "running",
            short: { tests: 3, tally: tally({ works: 2, broken: 1 }), passed: false },
            trials: { done: 5, of: 8 },
          }),
        ],
        evaluationRow({
          id: "r9",
          name: "",
          tries: 3,
          short: { tests: 57, tally: tally({ works: 55, broken: 2 }), passed: false },
        }),
        evaluationRow(),
        evaluationRow({ id: "r4", name: "Paid out", state: "stopped", stopped: "limit" }),
        judgesRow(),
      ),
    });
    await screen.findByRole("link", { name: "Before the change" });
    // Without a name of its own it is called after its model.
    const worst = said(rowOf(FAST_NAME));
    expect(worst).toContain("57 short and 2 long chats, 3 tries each");
    expect(worst).toMatch(/50%.*done right.*2 broken/);
    expect(said(rowOf("Before the change"))).toMatch(/50%.*done right.*Everything works.*\$2\.25/);
    expect(said(rowOf("Paid out"))).toContain("Provider’s limit reached");
    expect(said(rowOf(SLOW_NAME))).toMatch(/Judge.*20 graded chats.*70%.*of the pairs right/);
    // What still goes on stands above them, with how far it is.
    const running = section("Running now");
    const bar = running.getByRole("progressbar", { name: "How far Going is" });
    expect([bar.ariaValueNow, bar.ariaValueMax]).toEqual(["5", "8"]);
    expect(running.getByText("So far: 1 broken, 2 work, 1 of 2 long chats right")).toBeTruthy();
    expect(running.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Before the change" }).getAttribute("href")).toBe(
      "/chats/evaluations/r1",
    );
  });

  it("show a gap where there is nothing to say yet", async () => {
    visit("/chats/evaluations", {
      "/chat-evaluations": going(
        [],
        evaluationRow({ id: "a", name: "Only short", long: null }),
        evaluationRow({ id: "b", name: "Only long", short: null, long: { tests: 2, score: null } }),
        judgesRow({ name: "Too early", judged: null }),
      ),
    });
    await screen.findByRole("link", { name: "Only short" });
    expect(said(rowOf("Only short"))).toContain("2 short chats");
    expect(said(rowOf("Only long"))).toContain("None yet");
    expect(said(rowOf("Too early"))).toContain("None yet");
  });

  it("say what they are for while there is none", async () => {
    visit("/chats/evaluations", { "/chat-evaluations": going([]) });
    expect(await screen.findByRole("heading", { name: "There is no evaluation yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start the first one" })).toBeTruthy();
  });

  it("say why the last one ended", async () => {
    visit("/chats/evaluations", {
      "/chat-evaluations": going([], evaluationRow()),
      "/chat-evaluations/runner": { state: "broken", atOnce: 4, said: ["No key."] },
    });
    expect(await screen.findByText("No key.")).toBeTruthy();
  });

  it.each([
    ["new", "The evaluator has not started yet"],
    ["gone", "The evaluator is not running"],
  ])("say that the evaluator of a deployment is not there: %s", async (state, title) => {
    const seenAt = state === "gone" ? new Date(Date.now() - 600_000).toISOString() : null;
    visit("/chats/evaluations", {
      "/chat-evaluations": going([], evaluationRow()),
      "/chat-evaluations/runner": { state, works: !!seenAt, atOnce: 2, seenAt, said: [] },
    });
    expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
  });
});

describe("the test chats", () => {
  it("say who writes in a long one, what they want and what has to hold", async () => {
    const { user } = visit("/chats/evaluations/tests");
    const fold = await screen.findByRole("button", { name: /^Mends the shipping price/ });
    expect(fold.textContent).toContain("2 topics, 2 requirements");
    await user.click(fold);
    expect(
      screen.getByText(/A developer who writes short messages\. It needs a sandbox\./),
    ).toBeTruthy();
    expect(screen.getByText("“Where is it?”")).toBeTruthy();
    expect(screen.getByText("Orders over 50 ship for free")).toBeTruthy();
    expect(screen.getByText("(says only what is so)")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Short/ }));
    expect(where()).toBe("/chats/evaluations/tests?kind=short");
    expect(
      section("Reading code").getByText("Uses search_code. Says “here”. It needs a sandbox."),
    ).toBeTruthy();
  });
});

describe("the grading of the chats", () => {
  it("says how far the judge can be trusted, and asks a person about the rest", async () => {
    const { user, asked } = visit("/chats/evaluations/grading", {
      "/chat-evaluations/grading": chatGrading({
        judges: [judgeRow(), judgeRow({ model: FAST, roles: "roles-0", current: false })],
      }),
      "/chat-evaluations/grades": ({ query }: { query: Record<string, string> }) =>
        listed(gradeRow(query.filter === "sample" ? {} : { verdict: "unclear" })),
      "POST /chat-evaluations/grades/g1": {},
    });
    expect(
      (await screen.findByText("People agreed that it does not")).closest("div")!.textContent,
    ).toContain("3 of 4");
    expect(screen.getByText("had different instructions")).toBeTruthy();
    const open = section("Grades for a person to decide");
    expect(await open.findByRole("button", { name: "Grade it" })).toBeTruthy();
    expect(open.getByRole("link", { name: "Mends the shipping price" }).getAttribute("href")).toBe(
      "/chats/evaluations/trial/t9",
    );
    await user.click(button("Random sample"));
    await user.click(await screen.findByRole("button", { name: "The judge is right" }));
    expect(asked("/chat-evaluations/grades/g1")[0]!.body).toEqual({
      verdict: "missed",
      because: "",
    });
  });

  it("says when there is nothing to go by", async () => {
    visit("/chats/evaluations/grading?filter=ruled", {
      "/chat-evaluations/grading": chatGrading({
        inUse: null,
        judges: [],
        people: { met: { count: 0, of: 0 }, missed: { count: 0, of: 0 } },
        open: 0,
      }),
      "/chat-evaluations/grades": listed(),
    });
    expect(await screen.findByText(/No model was tried as a judge yet\./)).toBeTruthy();
    expect(await screen.findByText("Nobody has graded a chat yet.")).toBeTruthy();
    expect(screen.getAllByText("nobody has checked one yet")).toHaveLength(2);
  });
});
