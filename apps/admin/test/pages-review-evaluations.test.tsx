// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ago, MINUTE } from "./answers";
import {
  evaluationDetail,
  evaluationList,
  evaluationRow,
  HAIKU,
  OPUS,
  past,
  result,
  runner,
  SONNET,
  standing,
  testCase,
  time,
} from "./review-answers";
import { Failure, rowOf, said, section, where } from "./open";
import { visit, button } from "./review-pages";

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

  it("are one of the pages of the evaluator, which stay while somebody looks elsewhere", async () => {
    const { user } = visit("/reviews/evaluations", {
      "/evaluations": evaluationList([], evaluationRow()),
      "/evaluations/cases": [testCase("c1")],
      "/reviews/findings": new Failure(500, { message: "Not of interest" }),
    });
    await screen.findByRole("heading", { level: 1, name: "Evaluations" });
    const pages = within(screen.getAllByRole("navigation", { name: "Pages" })[0]!);
    expect(document.title).toBe("Evaluations of auto review · Agent Factory admin");
    await user.click(pages.getByRole("link", { name: "Test pull requests" }));
    expect(await screen.findByRole("link", { name: "Change c1" })).toBeTruthy();
    expect(where()).toBe("/reviews/evaluations/tests");
    expect(document.title).toBe("Test pull requests · Agent Factory admin");
    await user.click(pages.getByRole("link", { name: "Findings" }));
    expect(where()).toBe("/reviews/findings");
    expect(pages.getByRole("link", { name: "Test pull requests" })).toBeTruthy();
    // The group itself is no page. It only opens and closes.
    expect(pages.queryByRole("link", { name: "Evaluator" })).toBeNull();
    await user.click(pages.getByRole("button", { name: "Evaluator", expanded: true }));
    expect(pages.queryByRole("link", { name: "Test pull requests" })).toBeNull();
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
    const [, reviewer, score, , grader] = cells("A first look");
    expect(reviewer).toMatch(/^A first lookReviewer/);
    expect([score, grader]).toEqual(["75 of 100Score", "Claude Opus 5.6"]);
    const [, judged, right, , nobody] = cells("Can it grade?");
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
    expect(columns()).toEqual([
      "Chosen",
      "Evaluation",
      "Score",
      "State",
      "Judge",
      "Tokens",
      "Started",
    ]);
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

describe("all evaluations together", () => {
  it("puts the times of the models beside each other, for changes of the same size", async () => {
    const results = [
      result(OPUS, { times: [time(0, 99), time(500, 999, { median: 80 })] }),
      result(SONNET, { times: [time(100, 499, { median: 50 })] }),
      result(HAIKU, { times: [] }),
    ];
    visit("/reviews/evaluations/models", { "/evaluations/models": standing({ results }) });
    await screen.findByRole("heading", { name: "How long a review takes" });
    const times = section("How long a review takes");
    const rows = times
      .getAllByRole("row")
      .map((row) => [...row.children].map((cell) => said(cell).split("9 of 10")[0]));
    expect(rows).toEqual([
      ["Model", "Under 100 lines", "100 to 499 lines", "500 to 999 lines"],
      ["Claude Opus 5.6low", "24 s", "–", "1 min 20 s"],
      ["Claude Sonnet 5.6low, in use", "–", "50 s", "–"],
    ]);
  });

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
    for (const score of ["55", "75"]) expect(within(chart).getByText(score)).toBeTruthy();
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
