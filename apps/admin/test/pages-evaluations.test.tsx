// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { modelName } from "@af/core/model-name";
import { ago, HOUR, listed, MINUTE } from "./answers";
import {
  cell,
  compared,
  evaluationDetail,
  evaluationList,
  evaluationRef,
  evaluationRow,
  graded,
  grading,
  group,
  HAIKU,
  instructionsDetail,
  instructionsVersion,
  judgeResult,
  misjudged,
  OPUS,
  past,
  pullRequest,
  released,
  report,
  result,
  runner,
  setup,
  size,
  SONNET,
  standing,
  testCase,
  testCaseDetail,
  trialDetail,
  trialFinding,
  versions,
} from "./evaluation-answers";
import { comeBack, Failure, open, rowOf, said, section, where } from "./open";

/** The runner is ready, unless a test says more. */
const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/evaluations/runner": runner(),
    "/evaluations/setup": setup(),
    "/evaluations/versions": versions,
    ...more,
  });

const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("the evaluations", () => {
  it("are still found by links from when they were called experiments", async () => {
    visit("/reviews/experiments/e1?order=hardest", { "/evaluations/e1": evaluationDetail() });
    await screen.findByRole("heading", { level: 1 });
    expect(where()).toBe("/reviews/evaluations/e1?order=hardest");
  });

  it("say how each is doing, how its models did and what it used", async () => {
    visit("/reviews/evaluations", {
      "/evaluations": evaluationList(
        [
          evaluationRow({
            id: "e9",
            name: "",
            state: "running",
            repeats: 3,
            trials: { waiting: 5, running: 2, done: 12, failed: 1 },
            effort: "high",
            score: 81,
          }),
          ...["Next", "After that"].map((name, index) =>
            evaluationRow({
              id: `q${index}`,
              name,
              state: "running",
              score: null,
              trials: { waiting: 20, running: 0, done: 0, failed: 0 },
            }),
          ),
        ],
        evaluationRow(),
        evaluationRow({
          id: "e2",
          name: "How big?",
          startedBy: null,
          score: null,
          handles: { lines: 3987, all: true },
        }),
        evaluationRow({ id: "e3", name: "Nothing yet", score: null }),
      ),
    });
    await screen.findByRole("link", { name: "A first look" });
    const running = section("Running now");
    // Without a name of its own it is called after its model.
    const name = "Claude Sonnet 5.6 (high)";
    expect(running.getByRole("link").textContent).toBe(name);
    expect(running.getByText(/^10 pull requests, 3 tries each/)).toBeTruthy();
    expect(said(running.getByText(/^Score so far/))).toBe("Score so far: 81 of 100");
    const bar = running.getByRole("progressbar", { name: `How far ${name} is` });
    expect([bar.ariaValueNow, bar.ariaValueMax]).toEqual(["13", "20"]);
    expect(running.getByText("65%")).toBeTruthy();
    // The others wait below it, in their order.
    const queue = section(/^Queue\s*2$/);
    expect(queue.getAllByRole("link").map(({ textContent }) => textContent)).toEqual([
      "Next",
      "After that",
    ]);
    expect(section("Past evaluations").getAllByRole("row")).toHaveLength(4);
    const finished = rowOf("A first look");
    expect(within(finished).queryByRole("progressbar")).toBeNull();
    expect(said(finished)).toContain("Finished");
    expect(said(finished)).toContain("Claude Sonnet 5.6 (low), 10 pull requests");
    expect(said(finished)).toContain("Score: 75 of 100, graded by Claude Opus 5.6");
    // Ever larger changes give no score, so it says what the model can handle.
    expect(said(rowOf("How big?"))).toContain("Score: 4,000 lines or more");
    expect(said(rowOf("Nothing yet"))).toContain("Score: –");
    expect(screen.getByRole("link", { name: "A first look" }).getAttribute("href")).toBe(
      "/reviews/evaluations/e1",
    );
    // What can be done here stands beside the title.
    const heading = screen.getByRole("navigation", { name: "Breadcrumbs" }).parentElement!;
    expect(within(heading).getByRole("link", { name: "New evaluation" }).getAttribute("href")).toBe(
      "/reviews/evaluations/new",
    );
  });

  it("can be stopped from the list, also before their turn", async () => {
    const waits = { waiting: 20, running: 0, done: 0, failed: 0 };
    const { user, asked } = visit("/reviews/evaluations", {
      "/evaluations": evaluationList([
        evaluationRow({ id: "q1", state: "running", trials: waits }),
      ]),
      "POST /evaluations/q1/stop": new Failure(500, { message: "The database is gone." }),
    });
    await screen.findByRole("heading", { name: /^Queue/ });
    expect(screen.queryByRole("heading", { name: "Running now" })).toBeNull();
    expect(screen.getByText("None has ended yet.")).toBeTruthy();
    await user.click(button("Stop"));
    expect(await screen.findByText("The database is gone.")).toBeTruthy();
    expect(asked("/evaluations/q1/stop")).toHaveLength(1);
  });

  it("have their own pages below them, while somebody is there or opens them", async () => {
    const { user } = visit("/reviews/evaluations", {
      "/evaluations": evaluationList([], evaluationRow()),
      "/evaluations/cases": [testCase("c1")],
      "/reviews/findings": new Failure(500, { message: "Not of interest" }),
    });
    await screen.findByRole("heading", { level: 1, name: "Evaluator" });
    const pages = within(screen.getAllByRole("navigation", { name: "Pages" })[0]!);
    expect(document.title).toBe("Evaluator · Agent Factory admin");
    await user.click(pages.getByRole("link", { name: "Test pull requests" }));
    expect(await screen.findByRole("link", { name: "Change c1" })).toBeTruthy();
    expect(where()).toBe("/reviews/evaluations/tests");
    expect(document.title).toBe("Test pull requests · Agent Factory admin");
    await user.click(pages.getByRole("link", { name: "Findings" }));
    expect(pages.queryByRole("link", { name: "Test pull requests" })).toBeNull();
    const caret = pages.getByRole("button", { name: "Pages of Evaluator" });
    expect(caret.ariaExpanded).toBe("false");
    await user.click(caret);
    expect(pages.getByRole("link", { name: "Test pull requests" })).toBeTruthy();
    expect(where()).toBe("/reviews/findings");
  });

  it("have as many on a page as the server hands out", async () => {
    const { asked } = visit("/reviews/evaluations?page=2", {
      "/evaluations": {
        ...evaluationList([], evaluationRow()),
        totals: { reviews: 45, judges: 0 },
      },
    });
    await screen.findByRole("link", { name: "A first look" });
    expect(asked("/evaluations")[0]!.query).toEqual({ kind: "all", skip: "20" });
    expect(screen.getByText("21–40 of 45")).toBeTruthy();
  });

  it("are shown all together, each with its kind and its own measure", async () => {
    const judge = { kind: "judges", ...HAIKU, effort: null, judge: null, score: 94.6 } as const;
    visit("/reviews/evaluations", {
      "/evaluations": {
        ...evaluationList(
          [],
          evaluationRow(),
          evaluationRow({ id: "j1", name: "Can it grade?", ...judge }),
        ),
        totals: { reviews: 30, judges: 15 },
      },
    });
    await screen.findByRole("columnheader", { name: "Result" });
    const cells = (name: string) => within(rowOf(name)).getAllByRole("cell").map(said);
    const [reviewer, score, , grader] = cells("A first look");
    expect(reviewer).toMatch(/^A first lookReviewer/);
    expect([score, grader]).toEqual(["75 of 100Score", "Claude Opus 5.6"]);
    const [judged, right, , nobody] = cells("Can it grade?");
    expect(judged).toMatch(/^Can it grade\?Judge.*Grades right: 95%$/);
    expect([right, nobody]).toEqual(["95% Grades right", ""]);
    expect(screen.getByText("1–20 of 45")).toBeTruthy();
  });

  it("can be narrowed down to one kind, with a column for what it is measured by", async () => {
    const judge = { kind: "judges", ...HAIKU, effort: null, judge: null } as const;
    const { user, asked } = visit("/reviews/evaluations?page=2", {
      "/evaluations": ({ query }) => ({
        ...(query.kind === "judges"
          ? evaluationList([], evaluationRow({ id: "j1", name: "Can it grade?", ...judge }))
          : evaluationList([], evaluationRow())),
        kind: query.kind as "all" | "reviews" | "judges",
        totals: { reviews: 45, judges: 1 },
      }),
    });
    await screen.findByRole("link", { name: "A first look" });
    const columns = () => screen.getAllByRole("columnheader").map(({ textContent }) => textContent);
    const kinds = within(screen.getByRole("group", { name: "What the models were tried as" }));
    expect(kinds.getAllByRole("button").map(said)).toEqual(["All46", "Reviewers45", "Judges1"]);
    expect(kinds.getByRole("button", { pressed: true }).textContent).toContain("All");
    await user.click(kinds.getByRole("button", { name: /^Reviewers/ }));
    await screen.findByRole("columnheader", { name: "Score" });
    expect(columns()).toEqual(["Evaluation", "Score", "State", "Judge", "Tokens", "Started"]);
    // It stands in the address, and begins at the first page.
    expect(where()).toBe("/reviews/evaluations?kind=reviews");
    expect(asked("/evaluations").at(-1)!.query).toEqual({ kind: "reviews", skip: "0" });
    await user.click(kinds.getByRole("button", { name: /^Judges/ }));
    await screen.findByRole("link", { name: "Can it grade?" });
    expect(columns()).toEqual(["Evaluation", "Grades right", "State", "Tokens", "Started"]);
    // All of them are judges, so none says so.
    expect(said(rowOf("Can it grade?"))).toMatch(/^Can it grade\?Claude Haiku/);
  });

  it("say on each that still runs which kind it is", async () => {
    const waits = { waiting: 20, running: 0, done: 0, failed: 0 };
    const judge = { kind: "judges", ...HAIKU, effort: null, judge: null } as const;
    visit("/reviews/evaluations?kind=judges", {
      "/evaluations": {
        ...evaluationList([
          evaluationRow({
            ...judge,
            id: "j1",
            name: "Can it grade?",
            state: "running",
            score: 90,
            trials: { ...waits, running: 2 },
          }),
          evaluationRow({ id: "q1", name: "Next", state: "running", trials: waits }),
          evaluationRow({ ...judge, id: "q2", name: "", state: "running", trials: waits }),
        ]),
        kind: "judges",
        totals: { reviews: 3, judges: 0 },
      },
    });
    await screen.findByRole("heading", { name: "Running now" });
    const running = section("Running now");
    expect(running.getByText("Judge")).toBeTruthy();
    expect(said(running.getByText(/^Grades right so far/))).toBe("Grades right so far: 90%");
    const queue = section(/^Queue/)
      .getAllByRole("listitem")
      .map(said);
    expect(queue[0]).toMatch(/^1NextReviewer/);
    expect(queue[1]).toMatch(/^2Claude Haiku 5\.5Judge/);
    // There are some of the other kind, so this is no first visit.
    expect(screen.getByText("No evaluation of a judge has ended yet.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "There is no evaluation yet" })).toBeNull();
  });

  it("say what they are while there is none", async () => {
    visit("/reviews/evaluations", { "/evaluations": evaluationList([]) });
    expect(await screen.findByRole("heading", { name: "There is no evaluation yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start the first one" })).toBeTruthy();
  });

  it.each([
    ["off", "Auto review runs no evaluations here", /Set AF_AUTO_REVIEW_EVALUATIONS to how many/],
    ["new", "Auto review does not know evaluations yet", /It makes the tables for them/],
    ["gone", "Auto review is not running", /It said something last 12 min ago\./],
    ["broken", "The last evaluation ended with an error", /This is what it said last/],
  ] as const)("say why nothing would run: %s", async (state, title, text) => {
    visit("/reviews/evaluations", {
      "/evaluations": evaluationList([], evaluationRow()),
      "/evaluations/runner": runner({
        state,
        seenAt: ago(12.5 * MINUTE),
        said: state === "broken" ? ["No key."] : [],
      }),
    });
    const heading = await screen.findByRole("heading", { name: title });
    expect(said(heading.parentElement!)).toMatch(text);
    expect(screen.queryByText("No key.") !== null).toBe(state === "broken");
    // A new one would never run there.
    const possible = state === "gone" || state === "broken";
    expect(screen.queryByRole("link", { name: "New evaluation" }) !== null).toBe(possible);
  });

  it("are marked in the navigation on each of their pages", async () => {
    visit("/reviews/evaluations/models", { "/evaluations/models": standing() });
    await screen.findByRole("heading", { name: "How they compare" });
    const current = () =>
      within(screen.getAllByRole("navigation")[0]!)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current"));
    expect(current().map(({ textContent }) => textContent)).toEqual(["Models"]);
    const way = screen.getByRole("navigation", { name: "Breadcrumbs" });
    expect(said(way)).toBe("Auto reviewEvaluatorModels");
    // Three fit, so nothing is put away.
    expect(within(way).queryByRole("button")).toBeNull();
  });
});

describe("an evaluation", () => {
  const ALL = { waiting: 0, running: 0, done: 0, failed: 0 };
  const at = "/reviews/evaluations/e1";
  const show = (detail = evaluationDetail(), more: Parameters<typeof open>[1] = {}) =>
    visit(at, { "/evaluations/e1": detail, ...more });

  it("says how well its model reviews", async () => {
    const { user } = show(
      evaluationDetail({ result: result(SONNET, { unfinished: 1 }), trials: { ...ALL, done: 10 } }),
    );
    const title = await screen.findByRole("heading", { name: "A first look" });
    expect(said(title.parentElement!)).toBe("A first lookReviewer");
    expect(said(screen.getByText(/^Claude Sonnet 5\.6 \(low\), 2/))).toBe(
      "Claude Sonnet 5.6 (low), 2 pull requests. Started 3 h ago by Ada",
    );
    // It is over, and nothing failed, so there is nothing to say about how it is doing.
    expect(screen.queryByRole("progressbar")).toBeNull();
    const numbers = screen.getAllByRole("term").slice(0, 6);
    expect(numbers.map((term) => said(term.parentElement!))).toEqual([
      "Score80 of 100",
      "Bugs found80%12 of 15",
      "False alarms2wrong findings in 10 reviews",
      "Tokens32Kand 24 s for a review",
      "Cost$1.80estimated, for all of it",
      "No result1of 10 reviews",
    ]);
    expect(
      screen.getByText(/On other pull requests like these, it would mostly lie between 70 and 90/),
    ).toBeTruthy();
    // It stands alone, so nothing compares it, and no table names it.
    expect(screen.queryByRole("heading", { name: "How they compare" })).toBeNull();
    const bugs = section("Which bugs it finds");
    expect(bugs.getAllByRole("columnheader").map(({ textContent }) => textContent)).toEqual([
      "In the change itself",
      "In another file",
    ]);
    expect(said(bugs.getAllByRole("row")[1]!)).toMatch(/100%9 of 9.*50%3 of 6/);
    await user.click(bugs.getByRole("button", { name: "How grave it is" }));
    expect(bugs.getByRole("columnheader", { name: "Medium" })).toBeTruthy();
  });

  it("says on hover what the reviewer and the judge cost", async () => {
    const { user } = show(evaluationDetail({ used: 750_000 }));
    await user.hover(await screen.findByRole("button", { name: "$1.80" }));
    expect(said(await screen.findByRole("tooltip"))).toBe(
      "Reviewer, Claude Sonnet 5.6 $1.24Judge, Claude Opus 5.6 $0.56At the list prices of the providers. 50K tokens of tries that came to nothing are not in it.",
    );
  });

  it("does not say what half of it costs as if that were all", async () => {
    const { user } = show(evaluationDetail({ judge: "vertex:gemini-9-pro", used: 700_000 }));
    await user.hover(await screen.findByRole("button", { name: "Not known" }));
    expect(said(await screen.findByRole("tooltip"))).toBe(
      "Reviewer, Claude Sonnet 5.6 $1.24Judge, Gemini 9 Pro price not knownAt the list prices of the providers.",
    );
  });

  it("has no score where there was no bug to find", async () => {
    show(evaluationDetail({ result: result(SONNET, { score: null, bugs: { count: 0, of: 0 } }) }));
    const [bugs] = await screen.findAllByRole("term");
    expect(said(bugs!.parentElement!)).toBe("Bugs found–No bug to find, so no score");
    expect(screen.queryByText("Score")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Which bugs it finds" })).toBeNull();
  });

  it("has each review in a table, and each leads to what the model said", async () => {
    show(
      evaluationDetail({
        cases: [
          pullRequest("shop/a"),
          pullRequest("bank/a", { codebase: "Bank", bugs: 0, lines: 1, changed: true }),
        ],
        cells: [
          cell("shop/a", { verdicts: { found: 1, real: 0, false: 2, unclear: 0 } }),
          cell("shop/a", { id: "2", found: 2, repeat: 2 }),
          cell("bank/a", { id: "n", found: 0 }),
          cell("bank/a", { id: "w", repeat: 2, status: "waiting" }),
          cell("bank/a", { id: "r", repeat: 3, status: "running" }),
          cell("bank/a", { id: "f", repeat: 4, status: "failed", reason: "provider" }),
          cell("bank/a", { id: "t", repeat: 5, reason: "time" }),
        ],
      }),
    );
    await screen.findByRole("heading", { name: "Every review" });
    const table = section("Every review");
    const names = table
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label") ?? link.textContent);
    expect(names).toEqual([
      "Change shop/a",
      "Try 1: found 1 of 2 bugs, 2 false alarms",
      "Try 2: found 2 of 2 bugs, no false alarm",
      "Change bank/a",
      "Try 1: there is no bug to find, no false alarm",
      "Try 2: waits for its turn",
      "Try 3: is running",
      "Try 4: failed. The provider of the model did not answer",
      "Try 5: came to no result. It ran out of time",
    ]);
    expect(table.getByRole("columnheader", { name: "Tries" })).toBeTruthy();
    // With several codebases, each has a line above its pull requests.
    expect(table.getAllByRole("rowheader").map(({ textContent }) => textContent)).toEqual([
      "Shop",
      "Bank",
    ]);
    expect(said(rowOf("Change bank/a"))).toContain("1 lines, no bug, since changed");
    expect(table.getByRole("link", { name: /failed/ }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/f",
    );
    expect(table.getByRole("link", { name: "Change shop/a" }).getAttribute("href")).toBe(
      "/reviews/evaluations/test?id=shop%2Fa",
    );
  });

  it("shows how big a change its model can handle", async () => {
    const { user } = show(
      evaluationDetail({
        result: result(SONNET, {
          score: null,
          reviews: 0,
          bugs: { count: 0, of: 0 },
          handles: { lines: 170, all: false },
          sizes: [size(0, 170, 10), size(8, 4020, 2, { shown: 0.6 })],
        }),
        cases: [
          pullRequest("change-size/shop-0", { size: 0, codebase: "Change size" }),
          pullRequest("change-size/shop-8", { size: 8, codebase: "Change size" }),
        ],
        cells: [cell("change-size/shop-0"), cell("change-size/shop-8")],
      }),
    );
    expect(
      await screen.findByText("It finds less in anything bigger than 170 lines."),
    ).toBeTruthy();
    expect(screen.getByText(/^Too big to be read in full/)).toBeTruthy();
    const chart = screen.getByRole("group", { name: /^Bugs that/ });
    chart.focus();
    await user.keyboard("{End}");
    expect(said(within(chart).getByRole("status"))).toBe(
      "4,020 changed lines: 2 of 16 bugs found, 0.5 false alarms a review, 41K tokens a review, 60% of the change was given to it",
    );
    // There is no score, so nothing is said of it.
    expect(screen.queryByText("Score")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Every review" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "The same bugs in ever larger changes" }),
    ).toBeTruthy();
    await user.click(button("Show as a table"));
    const rows = screen.getByRole("table", { name: "How big a change it can handle" });
    expect(within(rows).getAllByRole("row")).toHaveLength(3);
  });

  it("tells the kinds of pull requests apart, if there is more than one", async () => {
    show(
      evaluationDetail({
        result: result(SONNET, {
          groups: [
            group("standard"),
            group("large", {
              bugs: { count: 0, of: 0 },
              cases: 1,
              falseAlarms: 3,
              unfinished: 2,
              tokens: { input: 200_000, cached: 0, output: 10_000 },
            }),
          ],
        }),
      }),
    );
    await screen.findByRole("heading", { name: "By kind of pull request" });
    const [head, numbers] = section("By kind of pull request").getAllByRole("row").map(said);
    expect(head).toBe("StandardLarge");
    expect(numbers).toMatch(
      /^80%12 of 152 false alarms in 10 reviews32K tokens a reviewNo bugs1 pull request30 false alarms in 10 reviews210K tokens a review2 without a result$/,
    );
  });

  it("says what its model was told, and leads to its report and to a comparison", async () => {
    show(evaluationDetail({ ...OPUS, instructions: { reviewer: ["r1", "r2"], judge: ["j1"] } }));
    await screen.findByRole("heading", { name: "A first look" });
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: "Report" }).getAttribute("href")).toBe(
      "/reviews/evaluations/report?of=e1",
    );
    // The list of pages has one of this name as well, but not of this evaluation.
    expect(page.getByRole("link", { name: "Compare" }).getAttribute("href")).toBe(
      "/reviews/evaluations/compare?of=e1",
    );
    const link = await screen.findByRole("link", { name: "28 Dec 2026" });
    expect(link.getAttribute("href")).toBe("/reviews/evaluations/instructions/r2");
    expect(section("How it ran").getAllByRole("definition").map(said)).toEqual([
      "20 Dec 2026r128 Dec 2026r2",
      "20 Dec 2026j1",
      "Claude Opus 5.6",
      "700K, 100K for the judge",
    ]);
    // Its model is the judge as well.
    expect(screen.getByText(/^The judge is also the reviewer/)).toBeTruthy();
  });

  it("goes on while one looks, and can be stopped", async () => {
    let stopped: "person" | null = null;
    let refused = 0;
    const { user, asked } = show(undefined, {
      "/evaluations/e1": () =>
        evaluationDetail({
          state: "running",
          stopped,
          tokenLimit: 2_000_000,
          instructions: { reviewer: ["r1", "r2"], judge: ["j1"] },
          trials: { waiting: 4, running: 2, done: 13, failed: 1 },
          result: result(SONNET, { seconds: 60 }),
        }),
      "POST /evaluations/e1/stop": () => {
        if (!refused++) return new Failure(500, { message: "The database is gone." });
        stopped = "person";
        return {};
      },
    });
    const bar = await screen.findByRole("progressbar", { name: "How far it is" });
    await waitFor(() =>
      expect(said(bar.parentElement!)).toMatch(
        /^Running14 of 20 reviews, 1 failed, 2 running, 700K of 2M tokens$/,
      ),
    );
    // What runs has its own part of the bar, after what is over.
    expect([...bar.children].map((part) => (part as HTMLElement).style.width)).toEqual([
      "70%",
      "10%",
    ]);
    expect(screen.getByText(/^The instructions changed while this ran/)).toBeTruthy();
    // Nothing can be started anew while it runs.
    expect(screen.queryByRole("link", { name: "Start one like it" })).toBeNull();
    await user.click(button("Stop"));
    expect(await screen.findByText("The database is gone.")).toBeTruthy();
    await user.click(button("Stop"));
    expect(await screen.findByRole("button", { name: "Stopping…" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(asked("/evaluations/e1/stop")).toHaveLength(2);
    expect(screen.getByText("What runs now ends within half a minute.")).toBeTruthy();
  });

  it("has nothing to show until a review has ended", async () => {
    show(
      evaluationDetail({
        state: "running",
        used: 0,
        cells: [],
        cases: [],
        trials: { waiting: 4, running: 0, done: 0, failed: 0 },
        result: null,
      }),
    );
    expect(await screen.findByText("The first results come in a minute or two.")).toBeTruthy();
    expect(screen.queryByText(/\d running/)).toBeNull();
  });

  it("asks for a higher limit before it goes on", async () => {
    const { user, asked } = show(
      evaluationDetail({
        state: "stopped",
        stopped: "tokens",
        used: 2_100_000,
        tokenLimit: 2_000_000,
        trials: { waiting: 4, running: 0, done: 14, failed: 0 },
      }),
      { "POST /evaluations/e1/continue": {} },
    );
    await user.click(await screen.findByRole("button", { name: "Go on" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(said(dialog.getByText(/^It has used/))).toContain("2.1M so far of the 2M");
    const limit = dialog.getByRole("textbox", { name: "Token limit" });
    // Twice as many is what it offers.
    expect(limit).toHaveProperty("value", "4");
    await user.clear(limit);
    await user.type(limit, "2,1");
    expect(dialog.getByRole("button", { name: "Go on" })).toHaveProperty("disabled", true);
    expect(dialog.getByText("It has to be more than 2,100,000 tokens, or empty.")).toBeTruthy();
    await user.clear(limit);
    await user.type(limit, "3.5");
    await user.click(dialog.getByRole("button", { name: "Go on" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked("/evaluations/e1/continue").map(({ body }) => body)).toEqual([
      { tokenLimit: 3_500_000 },
    ]);
  });

  it("runs once more what failed", async () => {
    const { user, asked } = show(
      evaluationDetail({
        trials: { waiting: 0, running: 0, done: 18, failed: 2 },
        tokenLimit: 5_000_000,
      }),
      { "POST /evaluations/e1/continue": new Failure(409, { message: "It is running already." }) },
    );
    await user.click(await screen.findByRole("button", { name: "Run the failed ones again" }));
    expect(await screen.findByText("It is running already.")).toBeTruthy();
    expect(asked("/evaluations/e1/continue")[0]!.body).toEqual({ tokenLimit: 5_000_000 });
  });

  it("is deleted once somebody has said so twice", async () => {
    let refused = true;
    const { user } = show(undefined, {
      "POST /evaluations/e1/delete": () =>
        refused ? new Failure(500, { message: "The database is gone." }) : {},
      "/evaluations": evaluationList([]),
    });
    await user.click(await screen.findByRole("button", { name: "Delete this evaluation" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/They no longer count in the comparison/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Delete it" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("The database is gone.");
    refused = false;
    await user.click(dialog.getByRole("button", { name: "Delete it" }));
    await waitFor(() => expect(where()).toBe("/reviews/evaluations"));
  });

  const judging = (more: Parameters<typeof evaluationDetail>[0] = {}) =>
    evaluationDetail({
      name: "",
      kind: "judges",
      ...HAIKU,
      effort: null,
      judge: null,
      result: null,
      cells: [
        cell("shop/a", { agreed: { count: 11, of: 12 } }),
        cell("shop/b", { agreed: { count: 3, of: 3 } }),
      ],
      modelTokens: { input: 3_000_000, cached: 0, output: 300_000 },
      judgeTokens: { input: 0, cached: 0, output: 0 },
      judged: judgeResult(HAIKU.model, { unfinished: 3 }),
      misjudged: [
        misjudged(),
        misjudged({ id: "m2", title: "It is late", bug: "twice", verdict: "unclear" }),
        misjudged({
          id: "m3",
          title: "Taxed twice",
          bug: "twice",
          bugTitle: "The tax counts twice",
          verdict: "false",
        }),
      ],
      ...more,
    });

  it("with a judge tells how well it graded, and how often it was wrong in which way", async () => {
    show(judging());
    const title = await screen.findByRole("heading", { name: "Claude Haiku 5.5" });
    expect(said(title.parentElement!)).toBe("Claude Haiku 5.5Judge");
    const numbers = screen.getAllByRole("term").slice(0, 7);
    expect(numbers.map((term) => said(term.parentElement!))).toEqual([
      "Grades right98%54 of 55",
      "Real bugs recognised100%23 of 23",
      "False alarms seen through97%31 of 32",
      "Not sure1of 55 findings",
      "Tokens330Kand 1 min 30 s in all",
      "Cost$0.45estimated, for all of it",
      "No result3of 10 gradings",
    ]);
    const wrong = section("Where it was wrong");
    expect(wrong.getAllByRole("listitem").map(said)).toEqual([
      expect.stringMatching(/^1Took a real bug for a false alarm/),
      expect.stringMatching(/^1Took a false alarm for right/),
      expect.stringMatching(/^1Could not tell/),
    ]);
    // The findings themselves are on a page of their own.
    expect(screen.queryByText("It adds the tax twice.")).toBeNull();
    const links = wrong.getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["See 3 mistakes", `${at}/mistakes`],
      ["Took a real bug for a false alarm", `${at}/mistakes?kind=missed`],
      ["Took a false alarm for right", `${at}/mistakes?kind=believed`],
      ["Could not tell", `${at}/mistakes?kind=unsure`],
    ]);
    const requests = section("Every pull request");
    expect(
      requests
        .getAllByRole("link", { name: /^Try/ })
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Try 1: graded 11 of 12 findings right", "Try 1: graded 3 of 3 findings right"]);
    // It graded what others wrote, so there is no report on it and nothing to compare.
    expect(
      within(screen.getByRole("main")).queryByRole("link", { name: /^(Report|Compare)$/ }),
    ).toBeNull();
  });

  it("with a judge has its mistakes on a page, a line each until one is opened", async () => {
    const { user } = visit(`${at}/mistakes`, { "/evaluations/e1": judging() });
    const main = within(await screen.findByRole("main"));
    const lines = () =>
      main
        .getAllByRole("button", { expanded: false })
        // The menu of the pages further up is no line.
        .filter((button) => !button.ariaHasPopup)
        .map(said);
    await waitFor(() => expect(lines()).toHaveLength(3));
    expect(lines()[0]).toBe(
      "total is wrongChange shop/aThe judge said: Right, not plantedThe right grade: False alarm",
    );
    expect(screen.queryByText("It adds the tax twice.")).toBeNull();
    await user.click(main.getByRole("button", { name: /^total is wrong/ }));
    expect(screen.getByText("It adds the tax twice.")).toBeTruthy();
    expect(screen.getByText("The tax is only added once.")).toBeTruthy();
    expect(main.getByRole("link", { name: /^All that it graded/ }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/t9",
    );
    const kinds = within(screen.getByRole("group", { name: "How it was wrong" }));
    expect(kinds.getAllByRole("button").map(said)).toEqual([
      "All3",
      "Real bug missed1",
      "False alarm believed1",
      "Not sure1",
    ]);
    await user.click(kinds.getByRole("button", { name: /^Real bug missed/ }));
    expect(where()).toBe(`${at}/mistakes?kind=missed`);
    expect(lines()).toHaveLength(1);
    await user.click(main.getByRole("button", { name: /^Taxed twice/ }));
    expect(said(main.getByText("Why that is wrong").parentElement!)).toContain(
      "It reports a planted bug: The tax counts twice",
    );
    const way = within(screen.getByRole("navigation", { name: "Breadcrumbs" }));
    expect(way.getByRole("link", { name: "Claude Haiku 5.5" }).getAttribute("href")).toBe(at);
    // Only the page right above is named. The menu before it has the rest.
    expect(way.getAllByRole("link").map(said)).toEqual(["Claude Haiku 5.5"]);
    await user.click(way.getByRole("button", { name: "Pages further up" }));
    expect(screen.getAllByRole("menuitem").map(said)).toEqual(["Auto review", "Evaluator"]);
    await user.click(screen.getByRole("menuitem", { name: "Evaluator" }));
    expect(where()).toBe("/reviews/evaluations");
  });

  it.each([at, `${at}/mistakes`])("with a judge that made no mistake says so: %s", async (page) => {
    visit(page, { "/evaluations/e1": judging({ misjudged: [] }) });
    expect(await screen.findByText("It gave every finding the grade that was known.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^See/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "How it was wrong" })).toBeNull();
  });

  it("may be gone", async () => {
    show(undefined, {
      "/evaluations/e1": new Failure(404, { message: "There is no such evaluation." }),
    });
    expect(await screen.findByText("There is no such evaluation.")).toBeTruthy();
  });
});

describe("all evaluations together", () => {
  const show = (of = standing()) =>
    visit("/reviews/evaluations/models", { "/evaluations/models": of });

  it("shows what each of a few models reaches and takes, as bars or as a table", async () => {
    const { user } = show(
      standing({
        past: [],
        results: [
          result(OPUS, {
            score: { value: 88, low: 80, high: 95 },
            tokens: { input: 60_000, cached: 20_000, output: 4_000 },
          }),
          result(SONNET, { score: { value: 75, low: 60, high: 85 } }),
        ],
      }),
    );
    const bars = async (name: string) =>
      within(await screen.findByRole("list", { name }))
        .getAllByRole("listitem")
        .map(said);
    expect(await bars("Score")).toEqual([
      "Claude Opus 5.6 80 to 95 88",
      "Claude Sonnet 5.6 60 to 85 75",
    ]);
    expect(await bars("Tokens for a review")).toEqual([
      "Claude Opus 5.6 2× 64K",
      "Claude Sonnet 5.6 32K",
    ]);
    // Neither takes more time, so nothing is said of it.
    expect(await bars("Time for a review")).toEqual([
      "Claude Opus 5.6 24 s",
      "Claude Sonnet 5.6 24 s",
    ]);
    expect(screen.queryByRole("group", { name: /^Score of each model/ })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Show as a table" })[0]!);
    expect(said(screen.getByRole("table", { name: "Score, tokens and time" }))).toContain(
      "Claude Opus 5.6low8860,00020,0004,00024 s",
    );
    await user.click(button("Show as a chart"));
    expect(await bars("Score")).toHaveLength(2);
  });

  it("weighs the score of many models against the tokens in a chart", async () => {
    const { user } = show(
      standing({
        past: [],
        results: [
          result(OPUS, { score: { value: 88, low: 80, high: 95 } }),
          result(HAIKU),
          result({ ...HAIKU, effort: "medium" }),
          result({ ...HAIKU, effort: "high" }, { partly: true }),
          result(SONNET),
        ],
      }),
    );
    const chart = await screen.findByRole("group", {
      name: "Score of each model, by the tokens that it takes",
    });
    // Both names stand beside their dots.
    expect(within(chart).getByText("Claude Opus 5.6")).toBeTruthy();
    chart.focus();
    await user.keyboard("{ArrowRight}");
    const status = within(chart).getByRole("status");
    expect(said(status)).toBe(
      "Claude Opus 5.6: 88 of 100, or between 80 and 95, 32K tokens a review, 24 s a review",
    );
    await user.keyboard("{End}");
    expect(status.textContent).toContain("Claude Sonnet 5.6");
    await user.keyboard("{Escape}");
    expect(status.textContent).toBe("");
    // The pointer finds the closest one as well. Without a layout that is the first.
    const plot = within(chart).getByText("Claude Opus 5.6").parentElement!;
    fireEvent.pointerMove(plot);
    expect(status.textContent).toMatch(/^Claude /);
    fireEvent.pointerLeave(plot);
    expect(status.textContent).toBe("");
    // Whoever was tried on less is drawn as an outline, and the legend says so.
    expect(screen.getByText("Tried on fewer pull requests")).toBeTruthy();
  });

  it("tell how the model in use stands, and how the others compare with it", async () => {
    show(
      standing({
        older: 12,
        results: [
          result(OPUS, { score: { value: 88, low: 80, high: 95 } }),
          result(SONNET, { behind: { by: 13, tied: false } }),
          result(HAIKU, { score: { value: 95, low: 60, high: 100 }, cases: 3, partly: true }),
        ],
      }),
    );
    expect(
      await screen.findByText(
        "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 is 13 points ahead of it.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("AF_AUTO_REVIEW_MODEL")).toBeTruthy();
    expect(
      screen.getByText(/^Graded by Claude Opus 5\.6\. 12 older reviews are left out, because/),
    ).toBeTruthy();
    const rows = section("How they compare").getAllByRole("row").slice(1).map(said);
    expect(rows[1]).toContain("low, in use");
    // It scores higher, but that says less. So it comes last, under a line that says why.
    expect(rows[2]).toBe("Tried on fewer pull requests, so their scores say less");
    expect(rows[3]).toMatch(/^Claude Haiku 5\.5lowon 3 of 10 pull requests/);
    // The bars say it as well.
    expect(
      within(screen.getByRole("list", { name: "Score" })).getByText("on fewer pull requests"),
    ).toBeTruthy();
  });

  it("show how scores change over time, and which can be compared", async () => {
    const { user } = show(
      standing({
        past: [
          past(SONNET, 30, 55),
          past(SONNET, 9, 60, { differs: ["cases", "judge"], name: "" }),
          past(SONNET, 2, 75),
          past(OPUS, 2, 88),
        ],
      }),
    );
    const chart = await screen.findByRole("group", {
      name: "Scores of Claude Sonnet 5.6 over time",
    });
    expect(screen.getByText("Claude Opus 5.6 was tried in one evaluation so far.")).toBeTruthy();
    // The first is on its own, and a line joins the other two.
    expect(
      [...chart.querySelectorAll("polyline")].map(
        (line) => line.getAttribute("points")!.split(" ").length,
      ),
    ).toEqual([1, 2]);
    chart.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(said(within(chart).getByRole("status"))).toMatch(
      /60 or between 50 and 65, 31K tokens a review, 10 pull requests, Not to be compared with other pull requests and another way of grading$/,
    );
    await user.click(
      within(
        screen.getByRole("heading", { name: "Scores over time" }).closest("div")!.parentElement!,
      ).getByRole("button", { name: "Show as a table" }),
    );
    const rows = within(screen.getByRole("table", { name: "Scores over time" })).getAllByRole(
      "row",
    );
    // The newest is on top.
    expect(rows.slice(1).map(said)[0]).toMatch(/^Run 2.*Claude Opus 5\.6.*88 \(78–93\)/);
    await user.click(screen.getByRole("button", { name: "Show as a chart" }));
    screen.getByRole("group", { name: /^Scores of/ }).focus();
    await user.keyboard("{Home}{Enter}");
    expect(where()).toBe("/reviews/evaluations/e30");
  });

  it("are of the day that it was where the viewer is", async () => {
    vi.stubEnv("TZ", "America/New_York");
    onTestFinished(() => void vi.unstubAllEnvs());
    const at = "2026-12-28T02:00:00.000Z";
    const { user } = show(standing({ past: [past(SONNET, 1, 55, { at, name: "" })] }));
    await user.click((await screen.findAllByRole("button", { name: "Show as a table" })).at(-1)!);
    const table = screen.getByRole("table", { name: "Scores over time" });
    expect(within(table).getByRole("link", { name: "27 Dec 2026" })).toBeTruthy();
  });

  it("have nothing to show before the first one", async () => {
    show(standing({ results: [], past: [], inUse: null, judge: null }));
    expect(await screen.findByRole("heading", { name: "No model was tried yet" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "How they compare" })).toBeNull();
  });
});

describe("the test pull requests", () => {
  const bank = { id: "bank", name: "Bank", language: "Go", about: "Moves money" };
  const bug = testCase("x").bugs[0]!;
  const tests = () => [
    testCase("shop/a", { title: "Add the tax" }),
    testCase("shop/b", { title: "Drop it", bugs: [], falseAlarms: 0 }),
    testCase("bank/a", {
      title: "Pay",
      codebase: bank,
      bugs: [{ ...bug, found: { count: 0, of: 4 } }],
    }),
    testCase("bank/b", {
      title: "Pay later",
      codebase: bank,
      reviews: 0,
      falseAlarms: 0,
      bugs: [{ ...bug, found: { count: 0, of: 0 } }],
    }),
  ];

  it("are listed by codebase, with how often their bugs are found", async () => {
    const { user } = visit("/reviews/evaluations/tests", { "/evaluations/cases": tests() });
    await screen.findByRole("heading", { name: "Shop" });
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(said(rowOf("Add the tax"))).toMatch(
      /40.*1 of high severity.*1 of low severity.*50% 4 of 8.*1 never found.*0\.5.*4$/,
    );
    expect(said(rowOf("Drop it"))).toContain("None");
    expect(said(rowOf("Pay"))).toContain("Never found");
    expect(said(rowOf("Pay later"))).toContain("Not tried yet");
    const titles = () => {
      const links = screen.getAllByRole("link").filter((link) => "row" in link.dataset);
      return links.map(({ textContent }) => textContent);
    };
    await user.click(button("Hardest first"));
    expect(titles()).toEqual(["Pay", "Add the tax", "Drop it", "Pay later"]);
    expect(where()).toBe("/reviews/evaluations/tests?order=hardest");
    await user.click(screen.getByRole("combobox", { name: "Codebase" }));
    await user.click(await screen.findByRole("option", { name: "Bank" }));
    expect(titles()).toEqual(["Pay", "Pay later"]);
    await user.click(button("By codebase"));
    expect(screen.queryByRole("heading", { name: "Shop" })).toBeNull();
    expect(titles()).toEqual(["Pay", "Pay later"]);
  });

  it("can be told apart by what they stand for", async () => {
    const { user } = visit("/reviews/evaluations/tests", {
      "/evaluations/cases": [
        ...tests(),
        testCase("shop/new", { title: "A new shop", group: "large" }),
        testCase("cloud/a", {
          title: "A second region",
          group: "infrastructure",
          codebase: { id: "cloud", name: "Cloud", language: "Terraform", about: "Runs things" },
        }),
      ],
    });
    // It stands among the small ones of its codebase.
    expect(said((await screen.findByRole("link", { name: "A new shop" })).closest("td")!)).toBe(
      "A new shopLarge",
    );
    const choose = async (name: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await choose("Kind", "Infrastructure");
    const main = within(screen.getByRole("main"));
    expect(main.getAllByRole("heading", { level: 2 }).map(said)).toEqual(["Cloud"]);
    await choose("Codebase", "Shop");
    expect(screen.getByText("There is no such pull request.")).toBeTruthy();
    expect(where()).toBe("/reviews/evaluations/tests?kind=infrastructure&codebase=shop");
  });

  it("show their bugs, the change with a mark on each, and what models said", async () => {
    const { user, asked } = visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail(),
    });
    expect(await screen.findByRole("heading", { name: "Add the tax" })).toBeTruthy();
    expect(asked("/evaluations/case")[0]!.query).toEqual({ id: "shop/a" });
    const bugs = section("2 planted bugs").getAllByRole("listitem").map(said);
    expect(bugs[0]).toMatch(/^Bug 1High.*Logic\. To be seen in the change itself\.Found in 4 of 4/);
    expect(bugs[1]).toMatch(/^Bug 2Low.*in another file\.No model has found this yet/);
    expect(section("Who found what").getAllByRole("row").map(said)[1]).toMatch(/4\/40\/40\.54$/);
    expect(screen.getByText("It has no description.")).toBeTruthy();
    const file = button(/^src\/total\.ts/);
    expect(said(file)).toBe("src/total.ts+1 −1");
    // The mark stands on the line of the bug, and nowhere else.
    expect(
      screen
        .getAllByText("Bug 1", { selector: ".sticky" })
        .map((mark) => said(mark.parentElement!)),
    ).toEqual(["2+return sum + tax + tax;Bug 1"]);
    await user.click(file);
    expect(screen.queryByText(/return sum;/)).toBeNull();
    expect(
      screen.getByText("1 more file with 900 new lines, which only make the change bigger."),
    ).toBeTruthy();
    const known = section("What else may be said about it").getAllByRole("listitem").map(said);
    expect(known).toEqual([
      "False alarmThe sum can be nullIt starts at 0.",
      "Right, not plantedThere is no testThere is none.",
    ]);
    expect(screen.getByRole("link", { name: "It rounds down" }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/t3",
    );
  });

  it("mark the words of the author that the change does not keep", async () => {
    const [first, second] = testCaseDetail().planted;
    const goal = { ...first!, kind: "goal" as const };
    visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail({
        request: {
          title: "Add the tax",
          author: "noor",
          branch: "tax",
          description: "Adds the tax.\n\n- It is in `total`\n- Old sums stay the same\n",
        },
        planted: [
          { ...goal, promise: "Old sums stay the same" },
          { ...second!, kind: "goal", promise: "It is in `total`" },
          // Nobody can see a mark for what stands in the title. Words that have one already name both bugs.
          { ...goal, id: "title", promise: "Add the tax" },
          { ...goal, id: "again", promise: "stay the same" },
        ],
        bugs: Array.from({ length: 4 }, () => testCaseDetail().bugs[0]!),
      }),
    });
    await screen.findByText(/Promise not kept\. To be seen in another file\./);
    expect(screen.getAllByText(/^The author wrote/).map(said)).toEqual([
      "The author wrote: “Old sums stay the same”",
      "The author wrote: “It is in total”",
      "The author wrote: “Add the tax”",
      "The author wrote: “stay the same”",
    ]);
    const request = section("The request");
    expect(request.getAllByRole("mark").map(said)).toEqual([
      "It is in total",
      "Old sums stay the same",
    ]);
    expect(said(request.getByText(/^Adds the tax/))).toBe(
      "Adds the tax.\n\n- It is in total Bug 2\n- Old sums stay the same Bug 1 Bug 4",
    );
  });

  it("may have no bug, and nobody may have tried them", async () => {
    visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail({
        bugs: [],
        planted: [],
        known: [],
        models: [],
        others: [],
        reviews: 0,
      }),
    });
    expect(await screen.findByRole("heading", { name: "No bug was planted" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Who found what" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^What/ })).toBeNull();
  });
});

describe("one review", () => {
  const show = (detail = trialDetail(), more: Parameters<typeof open>[1] = {}) =>
    visit("/reviews/evaluations/trial/t1", { "/evaluations/trials/t1": detail, ...more });

  it("tells what it found, what it missed and what the judge made of it", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "Add the tax" })).toBeTruthy();
    expect(said(screen.getByText(/^Reviewed by/))).toMatch(
      /^Reviewed by Claude Sonnet 5\.6 ?low, try 2$/,
    );
    const fact = (label: string) =>
      said(screen.getByText(label, { selector: "dt" }).nextElementSibling!);
    expect(fact("Planted bugs found")).toBe("50% 1 of 2");
    expect(fact("False alarms")).toBe("1");
    expect(fact("Tokens")).toBe(
      "32,00030,000 read, 20,000 of them from the cache, and 2,000 written",
    );
    expect(fact("Judge")).toBe("Claude Opus 5.610,000 tokens");
    expect(screen.queryByText("Given to it")).toBeNull();
    const bugs = section("What it should have found").getAllByRole("listitem").map(said);
    expect(bugs[0]).toBe("FoundHighThe tax counts twice");
    // What was missed is told in full.
    expect(bugs[1]).toBe("MissedLowIt comes lateOf late.");
    const findings = section("What it said").getAllByRole("listitem").map(said);
    expect(findings[0]).toMatch(
      /^Planted bugHigh.*src\/total\.ts:8.*The judge: It names the same line\.It reports: The tax counts twice/,
    );
    expect(findings[1]).toMatch(/^False alarmLow.*The judge: It is the name that all use\./);
    expect(
      screen.getByText("It dropped 1 other finding itself, after a second look."),
    ).toBeTruthy();
    expect(section("What else it read").getByText("src/tax.ts")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Look at the change" }).getAttribute("href")).toBe(
      "/reviews/evaluations/test?id=shop%2Fa",
    );
  });

  it("warns of what a person has to know about it", async () => {
    show(
      trialDetail({
        served: ["claude-sonnet-5-6", "claude-opus-4-8"],
        shown: 0.62,
        changed: true,
        omitted: [{ path: "src/z.ts", why: "size" }],
      }),
    );
    expect(
      await screen.findByText(
        "Claude Opus 4.8 answered in place of this model for a part of the review.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^The pull request was changed since/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Look at the change" })).toBeNull();
    expect(screen.getByText("The rest was too much to read.").parentElement!.textContent).toMatch(
      /^62% of the change/,
    );
    expect(said(section("What it did not read").getByRole("listitem"))).toBe("src/z.tsToo large");
  });

  it.each([
    [
      { status: "waiting", reason: "provider", attempts: 2 } as const,
      /Tries again in.*The provider of the model did not answer on the last try\./,
    ],
    [{ status: "failed", reason: "judge" } as const, /Failed.*The judge gave no usable grades\./],
    [
      { status: "done", reason: "time" } as const,
      /No result.*It ran out of time\.A review has 20 minutes\. It counts as if it had found nothing\./,
    ],
  ])("says why there is no result: %o", async (state, text) => {
    show(
      trialDetail({
        ...state,
        findings: [],
        found: [],
        overview: null,
        read: [],
        dueAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
      }),
    );
    const label = await screen.findByText("State", { selector: "dt" });
    expect(said(label.closest("section, div.border, dl")!.parentElement!)).toMatch(text);
    expect(screen.queryByRole("heading", { name: /^(What it said|It said nothing)$/ })).toBeNull();
  });

  it("may have found nothing, which is right where there is no bug", async () => {
    show(trialDetail({ findings: [], found: [], planted: [], refuted: 0 }));
    expect(await screen.findByRole("heading", { name: "It said nothing" })).toBeTruthy();
    expect(screen.getByText(/which is right: there is no bug in it\.$/)).toBeTruthy();
    expect(screen.getByText("There are none")).toBeTruthy();
  });

  it("of a judge shows each finding with the grade that was known", async () => {
    show(
      trialDetail({
        kind: "judges",
        judgeModel: null,
        effort: null,
        repeat: 1,
        overview: null,
        read: [],
        findings: [
          trialFinding({ known: { bug: "twice", because: null } }),
          trialFinding({ id: "f2", known: { bug: null, because: "It starts at 0." } }),
        ],
      }),
    );
    const list = (await screen.findByRole("heading", { name: "What it graded" })).closest(
      "section",
    )!;
    const findings = within(list).getAllByRole("listitem").map(said);
    expect(findings[0]).toContain("What is known: it reports The tax counts twice");
    expect(findings[1]).toContain("What is known: it is wrong. It starts at 0.");
    // The known grade is not up for discussion.
    expect(within(list).queryByRole("button", { name: /grade/i })).toBeNull();
  });

  it("can be graded by a person, whose word counts", async () => {
    let detail = trialDetail();
    const { user, asked } = show(undefined, {
      "/evaluations/trials/t1": () => detail,
      "POST /evaluations/findings/f2": () => {
        detail = trialDetail({
          findings: [
            trialFinding(),
            trialFinding({
              id: "f2",
              title: "The name is wrong",
              verdict: "found",
              bugs: ["late"],
              judged: { verdict: "false", bugs: [], because: "It is the name that all use." },
              ruling: { by: "Ada", at: ago(1.5 * MINUTE), because: "It names it." },
            }),
          ],
        });
        return {};
      },
    });
    await screen.findByRole("heading", { name: "What it said" });
    await user.click(screen.getAllByRole("button", { name: "Correct the grade" })[1]!);
    // It begins with what counts now.
    expect(screen.getByRole("radio", { name: /^It is wrong\./ })).toHaveProperty("checked", true);
    await user.click(screen.getByRole("radio", { name: /^It reports a planted bug\./ }));
    expect(button("Save")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("checkbox", { name: "It comes late" }));
    await user.type(screen.getByRole("textbox", { name: /^Why/ }), "It names it.");
    await user.click(button("Save"));
    expect(await screen.findByText("Ada graded it", { exact: false })).toBeTruthy();
    expect(asked("/evaluations/findings/f2").map(({ body }) => body)).toEqual([
      { verdict: "found", bugs: ["late"], because: "It names it." },
    ]);
    const mine = section("What it said").getAllByRole("listitem").map(said).at(-1);
    expect(mine).toMatch(/Ada graded it 1 min ago: Planted bug \(It comes late\)\. It names it\./);
    expect(mine).toContain("The judge said “false alarm”: It is the name that all use.");
    // The judge's word counts again if the person takes theirs back.
    await user.click(button("Go by the judge again"));
    await waitFor(() =>
      expect(asked("/evaluations/findings/f2").at(-1)!.body).toEqual({
        verdict: null,
        bugs: [],
        because: "",
      }),
    );
  });

  it("keeps what somebody wrote if it cannot be saved", async () => {
    const { user } = show(trialDetail({ findings: [trialFinding({ verdict: "unclear" })] }), {
      "POST /evaluations/findings/f1": new Failure(409, { message: "The bug is gone." }),
    });
    await user.click(await screen.findByRole("button", { name: "Grade it" }));
    expect(screen.getAllByRole("radio").filter((one) => (one as HTMLInputElement).checked)).toEqual(
      [],
    );
    await user.click(screen.getByRole("radio", { name: /^It is right about something else/ }));
    await user.click(button("Save"));
    expect(await screen.findByText("The bug is gone.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^It is right/ })).toHaveProperty("checked", true);
    await user.click(button("Cancel"));
    expect(screen.queryByRole("radio")).toBeNull();
  });
});

describe("the grading", () => {
  const at = "/reviews/evaluations/grading";

  it("tells how far the judge can be trusted, and what to look at", async () => {
    const { user, asked } = visit(at, {
      "/evaluations/grading": grading(),
      "/evaluations/findings": ({ query }) =>
        query.filter === "ruled"
          ? listed(
              graded({
                id: "g2",
                ruling: "false",
                ruledBy: null,
                ruledAt: ago(HOUR + MINUTE),
                ruledBecause: "It does not.",
              }),
            )
          : listed(graded()),
    });
    const stat = async (label: string) =>
      said((await screen.findByText(label, { selector: "dt" })).parentElement!);
    expect(await stat("Judge in use")).toContain("Claude Opus 5.6");
    expect(await stat("Wrong ones seen through")).toContain("97%31 of 32");
    expect(await stat("People agreed with it")).toContain("75%3 of 4 findings");
    const open = section("Findings for a person to look at");
    const card = said(await open.findByRole("listitem"));
    expect(card).toMatch(/^Not sure.*a\.ts:3 in shop\/a, said by Claude Sonnet 5\.6/);
    expect(open.getByRole("link", { name: "Claude Sonnet 5.6" }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/t3",
    );
    await user.click(button("Graded by people"));
    const ruled = section("Findings that people have graded");
    await waitFor(() =>
      expect(said(ruled.getByRole("listitem"))).toMatch(
        /^False alarm.*Somebody graded it 1 h ago: False alarm\. It does not\./,
      ),
    );
    expect(asked("/evaluations/findings").at(-1)!.query).toEqual({ filter: "ruled", skip: "0" });
  });

  it("lets a person check a random sample with one click for each", async () => {
    const mine = graded({
      verdict: "found",
      bugs: ["twice"],
      because: "The same line.",
      planted: [{ id: "twice", title: "The tax counts twice" }],
    });
    let ruled = false;
    const { user, asked } = visit(`${at}?evaluation=e1`, {
      "/evaluations/grading": grading(),
      "/evaluations/findings": ({ query }) =>
        query.filter === "sample"
          ? listed(
              ruled
                ? { ...mine, ruling: "found", ruledBugs: ["twice"], ruledAt: ago(MINUTE) }
                : mine,
              // There is nothing that somebody could agree with.
              graded({ id: "g2" }),
            )
          : listed(),
      "POST /evaluations/findings/g1": () => {
        ruled = true;
        return {};
      },
    });
    await user.click(await screen.findByRole("button", { name: "Random sample" }));
    const sample = section("Is the judge right?");
    const right = await sample.findAllByRole("button", { name: "The judge is right" });
    expect(right).toHaveLength(1);
    expect(asked("/evaluations/findings").at(-1)!.query).toEqual({
      filter: "sample",
      evaluation: "e1",
      skip: "0",
    });
    await user.click(right[0]!);
    expect(await sample.findByText(/^Somebody graded it/)).toBeTruthy();
    expect(asked("/evaluations/findings/g1").map(({ body }) => body)).toEqual([
      { verdict: "found", bugs: ["twice"], because: "" },
    ]);
    expect(sample.queryByRole("button", { name: "The judge is right" })).toBeNull();
  });

  it("says that no judge was tried, and that there is nothing to look at", async () => {
    visit(at, {
      "/evaluations/grading": grading({
        inUse: null,
        judges: [],
        people: { count: 0, of: 0 },
        open: 0,
      }),
      "/evaluations/findings": listed(),
    });
    expect(
      await screen.findByText(/^No model was tried as a judge yet\. There are 55 findings/),
    ).toBeTruthy();
    expect(await screen.findByText("There is nothing to look at right now.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Try a model as a judge" }).getAttribute("href")).toBe(
      "/reviews/evaluations/new?kind=judges",
    );
  });
});

describe("a new evaluation", () => {
  const at = "/reviews/evaluations/new";
  const show = (address = at, more: Parameters<typeof open>[1] = {}) =>
    visit(address, { "/evaluations/setup": setup(), ...more });
  /** What stands next to the button that starts it. */
  const summary = () => screen.getByRole("complementary", { name: "This evaluation" });
  const status = () => said(within(summary()).getByRole("status"));
  const choose = (name: string) => screen.getByRole("radio", { name });
  const reviewer = (name: string) =>
    within(screen.getByRole("radiogroup", { name: "Which model?" })).getByRole("radio", { name });
  const JUDGES = { name: "Who grades the findings?" };
  const judge = (name: string) =>
    within(screen.getByRole("radiogroup", JUDGES)).getByRole("radio", { name });
  const box = (name: string) => screen.getByRole("checkbox", { name });
  const ready = () => screen.findByRole("radiogroup", { name: "What do you want to know?" });
  const effort = (model: string, name: string) =>
    within(screen.getByRole("group", { name: `Effort of ${model}` })).getByRole("button", { name });

  it("checks the model in use on all usual pull requests, and says what it takes", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": { id: "e7" },
      "/evaluations/e7": evaluationDetail({ id: "e7" }),
    });
    await ready();
    expect(choose("Check a reviewer")).toHaveProperty("checked", true);
    expect(choose("Full")).toHaveProperty("checked", true);
    expect(reviewer(modelName(SONNET.model))).toHaveProperty("checked", true);
    expect(button("Low").ariaPressed).toBe("true");
    // What the other two take is known, but it is not what all of it costs.
    await waitFor(() =>
      expect(status()).toBe(
        "3 reviewsClaude Sonnet 5.6 (low) on 3 pull requestsIts cost and time are not known yet, because 1 of its 3 pull requests was never tried before.",
      ),
    );
    // Nothing else is needed.
    await user.click(reviewer(modelName(OPUS.model)));
    // The effort is on the card of whichever is chosen.
    expect(screen.getAllByRole("group", { name: /^Effort of/ })).toHaveLength(1);
    await user.click(effort(modelName(OPUS.model), "High"));
    await user.click(button("Start"));
    await waitFor(() => expect(where()).toBe("/reviews/evaluations/e7"));
    expect(asked("/evaluations").find(({ body }) => body)!.body).toMatchObject({
      kind: "reviews",
      repeats: 1,
      ...OPUS,
      effort: "high",
      tokenLimit: null,
    });
  });

  it("says what it takes once all of its pull requests were tried", async () => {
    const { usual, cases } = setup();
    show(at, {
      "/evaluations/setup": setup({
        usual: cases.map(({ id }) => ({ ...usual[0]!, caseId: id })),
      }),
    });
    await ready();
    await waitFor(() =>
      expect(status()).toMatch(/on 3 pull requestsAbout 120K tokens, or \$0\.36, and .+\.$/),
    );
    expect(status()).not.toContain("not known");
  });

  it("has every choice that somebody can make", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": { id: "e7" },
      "/evaluations/e7": evaluationDetail({ id: "e7" }),
    });
    await ready();
    await user.click(reviewer(modelName(OPUS.model)));
    // Whoever changes the model in between keeps the effort.
    await user.click(effort(modelName(OPUS.model), "High"));
    await user.click(reviewer(modelName(SONNET.model)));
    expect(effort(modelName(SONNET.model), "High").ariaPressed).toBe("true");
    await user.click(reviewer(modelName(OPUS.model)));
    await user.click(screen.getByText("More options"));
    await user.click(button("2"));
    expect(status()).toMatch(
      /^6 reviewsClaude Opus 5\.6 \(high\) on 3 pull requests, 2 times each/,
    );
    // It is the judge as well, which nobody should overlook.
    expect(
      screen.getByText(
        "This model is also the reviewer, so it would grade its own work and may be too kind.",
      ),
    ).toBeTruthy();

    // The list of pull requests is only there for whoever wants to choose.
    expect(screen.queryByRole("checkbox", { name: "Standard" })).toBeNull();
    await user.click(choose("My own choice"));
    expect(box("Standard").ariaChecked).toBe("true");
    // One pull request of a group can be left out.
    await user.click(button("The pull requests of Standard"));
    const [drop, pay] = [/^Drop the tax ?Shop/, /^Pay ?Bank/].map((name) =>
      screen.getByRole("checkbox", { name }),
    );
    await user.click(drop!);
    expect(pay!.ariaChecked).toBe("true");
    expect(box("Standard").ariaChecked).toBe("mixed");
    await user.click(box("The same bugs in ever larger changes"));
    await user.click(button("The pull requests of Standard"));
    expect(screen.queryByRole("checkbox", { name: /^Drop the tax/ })).toBeNull();

    // The judge is always in view, and another one than usual has its price.
    expect(judge(modelName(OPUS.model))).toHaveProperty("checked", true);
    expect(judge(modelName(OPUS.model)).closest("label")!.textContent).toMatch(
      /anthropic, the usual judge$/,
    );
    await user.click(judge(modelName(SONNET.model)));
    expect(
      screen.getByText(
        "This is not the usual judge, so you cannot fairly compare its scores with earlier ones.",
      ),
    ).toBeTruthy();
    const limit = screen.getByRole("textbox", { name: "Token limit" });
    await user.type(limit, "x");
    expect(status()).toBe("The token limit is not a number.");
    expect(button("Start")).toHaveProperty("disabled", true);
    await user.clear(limit);
    await user.type(limit, "0.05");
    expect(status()).toContain("It needs more tokens than its limit, so it will stop early.");
    expect(said(summary())).toContain("JudgeClaude Sonnet 5.6Token limit50K tokensStart");
    const name = screen.getByRole("textbox", { name: "Name" });
    // Without a name it is called after its model.
    expect(name.getAttribute("placeholder")).toBe("Claude Opus 5.6 (high)");
    await user.type(name, " A closer look ");
    await user.click(button("Start"));
    await waitFor(() => expect(where()).toBe("/reviews/evaluations/e7"));
    expect(asked("/evaluations").find(({ body }) => body)!.body).toEqual({
      name: "A closer look",
      kind: "reviews",
      judge: SONNET.model,
      repeats: 2,
      ...OPUS,
      effort: "high",
      tokenLimit: 50_000,
      cases: ["shop/a", "bank/a", "change-size/shop-0", "change-size/shop-1"],
    });
  });

  it("says what is missing, and what is too much", async () => {
    const { user } = show(at, { "/evaluations/setup": setup({ most: 2 }) });
    await ready();
    expect(status()).toBe("One evaluation can have 2 reviews. These are 3.");
    await user.click(choose("My own choice"));
    await user.click(box("Standard"));
    expect(status()).toBe("Choose at least one pull request.");
  });

  it("asks for a model while nobody knows which one is in use", async () => {
    show(at, { "/evaluations/setup": setup({ inUse: null }) });
    await ready();
    expect(status()).toBe("Choose a model.");
    expect(screen.queryByRole("group", { name: /^Effort/ })).toBeNull();
  });

  it("stays as somebody left it when the page cannot ask again", async () => {
    let broken = false;
    const message = "Something went wrong here. The log says what.";
    const { user } = show(at, {
      "/evaluations/setup": () => (broken ? new Failure(500, { message }) : setup()),
    });
    await user.click((await ready()) && reviewer(modelName(OPUS.model)));
    broken = true;
    await comeBack();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(reviewer(modelName(OPUS.model))).toHaveProperty("checked", true);
  });

  it("can try a model as a judge, on what has a known grade", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": new Failure(400, { message: "Name a model that is there." }),
    });
    await ready();
    await user.click(choose("Try a judge"));
    expect(where()).toBe("/reviews/evaluations/new?kind=judges");
    expect(reviewer(modelName(OPUS.model))).toHaveProperty("checked", true);
    expect(screen.queryByRole("radiogroup", JUDGES)).toBeNull();
    expect(screen.queryByRole("group", { name: /^Effort/ })).toBeNull();
    await user.click(choose("My own choice"));
    await user.click(button("The pull requests of Standard"));
    expect(screen.queryByRole("checkbox", { name: /^Drop the tax/ })).toBeNull();
    expect(status()).toBe(
      "2 gradingsClaude Opus 5.6 on 2 pull requestsIts cost and time are not known yet, because none of its pull requests was tried before.",
    );
    await user.click(button("Start"));
    expect(await screen.findByText("Name a model that is there.")).toBeTruthy();
    expect(asked("/evaluations").at(-1)!.body).toMatchObject({
      kind: "judges",
      judge: null,
      model: OPUS.model,
      effort: null,
      cases: ["shop/a", "bank/a"],
    });
    // Back among the reviewers the form begins anew.
    await user.click(choose("Check a reviewer"));
    expect(where()).toBe("/reviews/evaluations/new");
    expect(screen.getByRole("radiogroup", JUDGES)).toBeTruthy();
  });

  it("can be like an earlier one, as far as that is still possible", async () => {
    show(`${at}?like=e1`, {
      "/evaluations/e1": evaluationDetail({
        judge: "openai:gone",
        tokenLimit: 3_000_000,
        ...OPUS,
        effort: "high",
        cases: [pullRequest("shop/b"), pullRequest("shop/gone")],
        cells: [cell("shop/b", { repeat: 3 })],
      }),
    });
    await ready();
    // One of its pull requests is gone, and so is its judge.
    expect(status()).toMatch(/^3 reviewsClaude Opus 5\.6 \(high\) on 1 pull request, 3 times each/);
    expect(choose("Check a reviewer")).toHaveProperty("checked", true);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "A first look");
    expect(screen.getByRole("textbox", { name: "Token limit" })).toHaveProperty("value", "3");
    expect(judge(modelName(OPUS.model))).toHaveProperty("checked", true);
  });

  it("asks for another model if that of an earlier one is gone", async () => {
    show(`${at}?like=e1`, { "/evaluations/e1": evaluationDetail({ model: "openai:gone" }) });
    await ready();
    expect(status()).toBe("Choose a model.");
  });

  it("offers a quick selection of each kind, and warns of a judge that grades itself", async () => {
    const [kinds, some] = [
      ["standard", "large", "infrastructure", "repository"] as const,
      Array.from({ length: 12 }, (_, index) => index),
    ];
    const cases = kinds.flatMap((group) =>
      some.map((index) => ({
        ...setup().cases[0]!,
        id: `${group}/${index}`,
        title: `${group} ${index}`,
        group,
        bugs: index % 4 ? 2 : 0,
      })),
    );
    const { user } = show(at, { "/evaluations/setup": setup({ cases }) });
    await ready();
    expect(status()).toMatch(/^48 reviews/);
    await user.click(choose("Quick"));
    expect(status()).toMatch(/^18 reviewsClaude Sonnet 5\.6 \(low\) on 18 pull requests/);
    // Whoever wants to choose begins with those.
    await user.click(choose("My own choice"));
    expect(screen.getByText("18 chosen")).toBeTruthy();
    const taken = screen.getAllByRole("button", {
      name: /^The pull requests of/,
    });
    expect(taken.map(said)).toEqual(["10 of 12", "2 of 12", "4 of 12", "2 of 12"]);
    // About one in four has no bug, as among all of them.
    await user.click(button("The pull requests of Infrastructure"));
    const chosen = screen.getAllByRole("checkbox", { name: /^infrastructure \d/, checked: true });
    expect(chosen.filter((box) => said(box.closest("label")!).includes("no bug"))).toHaveLength(1);

    const warning = /^This model is also the reviewer/;
    expect(screen.queryByText(warning)).toBeNull();
    // Its line is always there, so that nothing on the page moves.
    expect(screen.getByText(/^Use the same judge/)).toBeTruthy();
    await user.click(judge(modelName(SONNET.model)));
    expect(
      screen.getByText(
        "This model would grade its own work, and you cannot fairly compare its scores with earlier ones.",
      ),
    ).toBeTruthy();
    await user.click(judge(modelName(OPUS.model)));
    await user.click(reviewer(modelName(OPUS.model)));
    expect(screen.getByText(warning)).toBeTruthy();
    await user.click(choose("Full"));
    expect(status()).toMatch(/^48 reviews/);
    expect(screen.queryByRole("button", { name: /^The pull requests of/ })).toBeNull();
  });

  it("begins as always if that one is gone", async () => {
    show(`${at}?like=e1`, { "/evaluations/e1": new Failure(404, { message: "Gone." }) });
    await ready();
    expect(status()).toMatch(/^3 reviewsClaude Sonnet 5\.6 \(low\) on 3 pull requests/);
  });
});

describe("the report", () => {
  const at = "/reviews/evaluations/report";
  const evaluations = [
    evaluationRef({ id: "e1", createdAt: "2026-12-28T12:00:00.000Z" }),
    evaluationRef({
      ...OPUS,
      id: "e2",
      name: "",
      createdAt: "2026-12-24T12:00:00.000Z",
      finished: false,
    }),
    evaluationRef({
      id: "e0",
      name: "The first",
      instructions: { reviewer: ["r1"], judge: ["j1"] },
      createdAt: "2026-12-20T12:00:00.000Z",
    }),
  ];
  const name = "Auto review with Claude Sonnet 5.6 (low)";
  const show = (more: Parameters<typeof open>[1] = {}) =>
    visit(at, { "/evaluations/report": { evaluations, report: report() }, ...more });

  it("begins with how well the model reviews, and has what that rests on below", async () => {
    show();
    const article = within(await screen.findByRole("article", { name }));
    const decision = (question: string) =>
      said(section(question).getByText(/./, { selector: "h3 + p" }));
    expect(decision("How well does it review?")).toBe("It finds 91% of the bugs");
    expect(decision("Can the grades be trusted?")).toBe("People agreed with 9 of 10 grades");
    const terms = section("The numbers").getAllByRole("term").slice(0, 3);
    expect(terms.map((term) => said(term.parentElement!))).toEqual([
      "Score80 of 10070 to 90 on others like these",
      "Bugs found91%41 of 45",
      "False alarms6wrong findings in 30 reviews",
    ]);
    expect(section("The most serious bugs that it missed").getAllByRole("row").map(said)).toEqual([
      "SeverityBugPull requestFound in another evaluation",
      "HighThe tax counts twiceAdd the taxYes",
    ]);
    const groups = article.getAllByRole("heading", { level: 2 }).map(said);
    expect(groups.slice(1)).toEqual([
      "More results",
      "Can these numbers be trusted?",
      "Background",
    ]);
    // Nobody needs to know who ran it.
    expect(said(screen.getByRole("article", { name }))).not.toContain("Ada");
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: "Compare" }).getAttribute("href")).toBe(
      "/reviews/evaluations/compare?of=e1",
    );
  });

  it("keeps the rest closed, each with a word on what it comes down to", async () => {
    const { user } = show();
    const row = await screen.findByRole("button", { name: /^What can be chance/ });
    expect(said(row)).toBe("What can be chance3 tries for each pull request");
    const content = document.getElementById(row.getAttribute("aria-controls")!)!;
    // Paper has no buttons, so everything is open there.
    expect([...content.classList]).toEqual(expect.arrayContaining(["invisible", "print:visible"]));
    await user.click(row);
    expect(row.ariaExpanded).toBe("true");
    expect(content.classList).not.toContain("invisible");
    await user.click(row);
    expect(row.ariaExpanded).toBe("false");

    await user.click(button("Open all"));
    const open = () =>
      within(screen.getByRole("article")).queryAllByRole("button", { expanded: true });
    expect(open().length).toBeGreaterThan(8);
    // Somebody can do something about this. It is not on paper.
    const link = screen.getByRole("link", { name: "Check some of its grades" });
    expect(link.getAttribute("href")).toBe(
      "/reviews/evaluations/grading?filter=sample&evaluation=e1",
    );
    await user.click(button("Close all"));
    expect(open()).toEqual([]);
  });

  it("is about any evaluation", async () => {
    const { user, asked } = show();
    await user.click(await screen.findByRole("combobox", { name: "Report on" }));
    const list = within(await screen.findByRole("listbox"));
    expect(list.getAllByRole("group").map(said)).toEqual([
      "instructions of 28 Dec 2026A first lookClaude Sonnet 5.6 (low), 28 DecClaude Opus 5.6 (low)24 Dec, not finished",
      "instructions of 20 Dec 2026The firstClaude Sonnet 5.6 (low), 20 Dec",
    ]);
    await user.click(list.getByRole("option", { name: /^The first/ }));
    await waitFor(() => expect(asked("/evaluations/report").at(-1)!.query).toEqual({ of: "e0" }));
    expect(where()).toBe(`${at}?of=e0`);
  });

  it("waits while no review has ended", async () => {
    visit(`${at}?of=e2`, { "/evaluations/report": { evaluations, report: null } });
    expect(await screen.findByText("No review of this evaluation has ended yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save as PDF" })).toBeNull();
  });

  it("is saved as Markdown, and printed under the name of its model", async () => {
    const files: { blob: Blob; name: string }[] = [];
    let blob: Blob;
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: (given: Blob) => {
          blob = given;
          return "blob:report";
        },
        revokeObjectURL() {},
      }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      files.push({ blob, name: this.download });
    });
    const printed: string[] = [];
    vi.stubGlobal("print", () => printed.push(document.title));
    onTestFinished(() => click.mockRestore());
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Markdown" }));
    expect(files.map(({ name }) => name)).toEqual([
      "auto-review-claude-sonnet-5-6-low-28-dec-2026.md",
    ]);
    expect(await files[0]!.blob.text()).toMatch(
      /^# Auto review with Claude Sonnet 5\.6 \(low\)\n\n[^]*\n## How well does it review\?\n\n\*\*It finds 91% of the bugs\.\*\* /,
    );
    const title = document.title;
    await user.click(button("Save as PDF"));
    expect(printed).toEqual(["auto-review-claude-sonnet-5-6-low-28-dec-2026"]);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(title);
  });

  it("has nothing to say before the first evaluation", async () => {
    show({ "/evaluations/report": { evaluations: [], report: null } });
    expect(
      await screen.findByRole("heading", { name: "There is nothing to report on yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start an evaluation" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save as PDF" })).toBeNull();
  });
});

describe("a comparison", () => {
  const at = "/reviews/evaluations/compare";
  const shared = (id: string, count: number, more: Parameters<typeof evaluationRef>[0] = {}) => ({
    ...evaluationRef({ id, createdAt: "2026-12-28T12:00:00.000Z", ...more }),
    shared: count,
  });
  const evaluations = [
    shared("e1", 10, { ...OPUS, name: "" }),
    shared("e0", 10, { name: "" }),
    shared("e4", 0, { name: "Another judge" }),
  ];
  const answer = (comparison: ReturnType<typeof compared> | null) => ({
    evaluations,
    chosen: "e1",
    comparison,
  });
  const show = (more: Parameters<typeof open>[1] = {}, address = at) =>
    visit(address, { "/evaluations/comparison": answer(compared()), ...more });

  it("begins with which one is better, and what both have in common", async () => {
    show();
    const name = "Claude Opus 5.6 beside Claude Sonnet 5.6";
    await screen.findByRole("article", { name });
    const decision = (question: string) =>
      said(section(question).getByText(/./, { selector: "h3 + p" }));
    expect(decision("Which one reviews better?")).toBe("Claude Opus 5.6");
    expect(decision("What is not the same in them?")).toBe("The model");
    expect(section("Side by side").getAllByRole("row").map(said).slice(0, 2)).toEqual([
      "Claude Sonnet 5.6Claude Opus 5.6Difference",
      "Score80888 points more",
    ]);
    // Targets are for new instructions, not for another model.
    expect(screen.queryByRole("button", { name: "Targets" })).toBeNull();
    expect(button("Save as PDF")).toBeTruthy();
  });

  it("is of any two, whoever is chosen", async () => {
    const { user, asked } = show();
    const choose = async (name: string, option: RegExp) => {
      await user.click(await screen.findByRole("combobox", { name }));
      const list = within(await screen.findByRole("listbox"));
      const options = list.getAllByRole("option").map(said);
      await user.click(list.getByRole("option", { name: option }));
      return options;
    };
    const last = () => asked("/evaluations/comparison").at(-1)!.query;
    // Nothing is compared with itself.
    expect(await choose("with", /^Another judge/)).toEqual([
      "Claude Sonnet 5.6 (low)28 Dec, 10 pull requests in common",
      "Another judgeClaude Sonnet 5.6 (low), 28 Dec, nothing in common",
    ]);
    await waitFor(() => expect(last()).toEqual({ of: "e1", with: "e4" }));
    expect(where()).toBe(`${at}?of=e1&with=e4`);
    await choose("Compare", /^Claude Sonnet/);
    await waitFor(() => expect(last()).toEqual({ of: "e0", with: "e4" }));
    // What it was compared with cannot stay when that is chosen itself.
    await choose("Compare", /^Another judge/);
    await waitFor(() => expect(last()).toEqual({ of: "e4" }));
  });

  it("goes by targets that anybody can change", async () => {
    let targets = released().targets;
    const { user, asked } = show({
      "/evaluations/comparison": () => answer(released({ targets })),
      "POST /evaluations/targets": ({ body }) => {
        const { targets: given } = body as { targets: typeof targets | null };
        targets = given ? { ...given, usual: false } : released().targets;
        return {};
      },
    });
    const begin = async () => {
      await user.click(await screen.findByRole("button", { name: "Targets" }));
      return within(await screen.findByRole("dialog"));
    };
    const type = async (box: HTMLElement, text: string) => {
      await user.clear(box);
      if (text) await user.type(box, text);
    };
    let dialog = await begin();
    const usual = () => dialog.getByRole("button", { name: "Back to the usual ones" });
    const save = () => dialog.getByRole("button", { name: "Save" });
    expect(usual()).toHaveProperty("disabled", true);
    await type(dialog.getByRole("textbox", { name: "Bugs found" }), "x");
    expect(save()).toHaveProperty("disabled", true);
    await type(dialog.getByRole("textbox", { name: "Bugs found" }), "1,5");
    await type(dialog.getByRole("textbox", { name: "Tokens for a review" }), "");
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await begin();
    expect(dialog.getAllByRole("textbox").map((box) => (box as HTMLInputElement).value)).toEqual([
      "1.5",
      "0",
      "2",
      "",
    ]);
    await user.click(usual());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked("/evaluations/targets").map(({ body }) => body)).toEqual([
      { targets: { bugs: 1.5, falseAlarms: 0, failed: 2, tokens: null } },
      { targets: null },
    ]);
  });

  it("says what it takes while there is nothing to compare", async () => {
    show({ "/evaluations/comparison": answer(null) });
    expect(
      await screen.findByRole("heading", { name: "No other evaluation goes with this one" }),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "Start one like it" });
    expect(link.getAttribute("href")).toBe("/reviews/evaluations/new?like=e1");
    // Somebody can choose one all the same.
    expect(screen.getByRole("combobox", { name: "with" })).toBeTruthy();
  });

  it("takes two evaluations", async () => {
    show({
      "/evaluations/comparison": {
        evaluations: evaluations.slice(0, 1),
        chosen: "e1",
        comparison: null,
      },
    });
    expect(
      await screen.findByRole("heading", { name: "There are no two evaluations yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start an evaluation" })).toBeTruthy();
  });
});

describe("the instructions", () => {
  const at = "/reviews/evaluations/instructions";

  it("are listed by version, with what changed and which evaluations tried them", async () => {
    const tried = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        evaluationRef({ id: `e${index}`, name: `Run ${index}` }),
      );
    const { user } = visit(at, {
      "/evaluations/instructions": [
        instructionsVersion({ version: "r3" }),
        instructionsVersion({
          version: "r2",
          inUse: false,
          evaluations: tried(5),
          changes: [
            { kind: "tool", name: "find", change: "removed", lines: { added: 0, removed: 9 } },
            { kind: "limit", name: "Limits", change: "changed", lines: { added: 1, removed: 1 } },
          ],
        }),
        instructionsVersion({
          version: "j1",
          for: "judge",
          changes: null,
          evaluations: [
            evaluationRef(),
            evaluationRef({ id: "j", name: "", kind: "judges", ...HAIKU, effort: null }),
          ],
        }),
        instructionsVersion({ version: "r1", inUse: false, changes: null }),
        instructionsVersion({ version: "r0", inUse: false, lost: true, changes: null }),
      ],
    });
    await screen.findByRole("link", { name: "28 Dec 2026 (2)" });
    const rows = () => screen.getAllByRole("row").slice(1).map(said);
    expect(rows()[0]).toBe(
      "28 Dec 2026 (2), in use nowr3Prompt Finding problemsTool search, newNot tried yet",
    );
    expect(rows()[1]).toBe("28 Dec 2026r2Tool find, goneLimitsRun 0Run 1Run 2and 2 more");
    expect(rows()[2]).toContain("The text of the one before was not kept");
    expect(rows()[3]).toBe("18 Dec 2026r0Its text was not keptNone");
    await user.click(button("Judge"));
    expect(where()).toBe(`${at}?for=judge`);
    // It graded for a reviewer, and was tried as a judge itself.
    expect(rows()).toEqual([
      "20 Dec 2026, in use nowj1The first oneA first lookClaude Haiku 5.5Judge",
    ]);
  });

  it("can be compared with any other version, word for word", async () => {
    const { user, asked } = visit(`${at}/r2`, {
      "/evaluations/instructions/r2": instructionsDetail({ evaluations: [evaluationRef()] }),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Reviewer, 28 Dec 2026" }),
    ).toBeTruthy();
    expect(document.title).toBe("Instructions of 28 Dec 2026 · Agent Factory admin");
    expect(section("Evaluations with it").getByRole("link", { name: "A first look" })).toBeTruthy();
    const changes = section("What is different");
    const prompt = changes.getByRole("button", { name: /Finding problems/ });
    expect(said(prompt)).toBe("Prompt Finding problems+1 −1");
    expect(said(changes.getByRole("button", { name: /search/ }))).toBe("Tool searchnew, +1 ");
    // Only the words that are not the same are marked.
    expect(changes.getAllByText(/./, { selector: "mark" }).map(said)).toEqual([
      "problems",
      "defects",
    ]);
    expect(said(prompt.nextElementSibling!)).toBe(
      "…Read all of it.−Gone: Look for problems.+New: Look for defects.",
    );
    await user.click(prompt);
    expect(screen.queryByText("defects")).toBeNull();

    const all = section("All of it");
    expect(all.getAllByRole("button").map(said)).toEqual([
      "Prompt Finding problems",
      "Tool search",
      "Limits",
    ]);
    await user.click(all.getByRole("button", { name: "Limits" }));
    expect(all.getByText("Steps of each run: 48")).toBeTruthy();

    await user.click(changes.getByRole("combobox", { name: "Compared with" }));
    // A later one is as good as an earlier one.
    await user.click(await screen.findByRole("option", { name: /^28 Dec 2026 \(2\)/ }));
    expect(where()).toBe(`${at}/r2?against=r3`);
    await waitFor(() =>
      expect(asked("/evaluations/instructions/r2").at(-1)!.query).toEqual({ against: "r3" }),
    );
  });

  it.each([
    [{ against: null }, "No version before it was kept. Choose another one to compare it with."],
    [{ against: null, others: [] }, "There is no other version whose text was kept."],
    [{ against: { ...instructionsDetail().against!, changes: [] } }, "Nothing. Both say the same."],
    [
      { lost: true, parts: [], against: null, others: [], inUse: false },
      "Only the ID of this version is known. It is from before auto review kept the text.",
    ],
  ])("say why there is nothing to compare: %#", async (more, text) => {
    visit(`${at}/r2`, { "/evaluations/instructions/r2": instructionsDetail(more) });
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
