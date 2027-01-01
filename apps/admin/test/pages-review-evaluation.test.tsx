// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EvaluationDetail, SoughtBug } from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import {
  OPUS,
  cell,
  evaluationDetail,
  evaluationList,
  group,
  HAIKU,
  judgeResult,
  misjudged,
  pullRequest,
  result,
  size,
  SONNET,
  time,
} from "./review-answers";
import { Failure, type open, rowOf, said, section, where } from "./open";
import { visit, RESULTS, button } from "./review-pages";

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
    const numbers = screen.getAllByRole("term").slice(0, 7);
    expect(numbers.map((term) => said(term.parentElement!))).toEqual([
      "Score80 of 100",
      "Bugs found80%12 of 15",
      "False alarms2wrong findings in 10 reviews",
      "Tokens32Kfor a review",
      "Time24 sor less for half of the reviews",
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
    const { user } = show(
      evaluationDetail({
        cases: [
          pullRequest("shop/a"),
          pullRequest("bank/a", { codebase: "Bank", bugs: 0, lines: 1, changed: true }),
        ],
        cells: [
          cell("shop/a", { verdicts: { found: 1, real: 0, false: 2, unclear: 0 } }),
          cell("shop/a", { id: "2", found: 2, repeat: 2 }),
          cell("bank/a", { id: "n", found: 0 }),
          cell("bank/a", { id: "w", repeat: 2, status: "waiting", seconds: null }),
          cell("bank/a", { id: "r", repeat: 3, status: "running", seconds: null }),
          cell("bank/a", {
            id: "f",
            repeat: 4,
            status: "failed",
            reason: "provider",
            seconds: null,
          }),
          cell("bank/a", { id: "t", repeat: 5, reason: "time", seconds: 1200 }),
        ],
      }),
    );
    await user.click(await screen.findByRole("button", { name: "By how the review went" }));
    const table = section(RESULTS);
    const names = table
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label") ?? link.textContent)
      .map((name) => name.replaceAll("\u00a0", " "));
    expect(names).toEqual([
      "Change shop/a",
      "Try 1: found 1 of 2 bugs, 2 false alarms, in 24 s",
      "Try 2: found 2 of 2 bugs, no false alarm, in 24 s",
      "Change bank/a",
      "Try 1: there is no bug to find, no false alarm, in 24 s",
      "Try 2: waits for its turn",
      "Try 3: is running",
      "Try 4: failed. The provider of the model did not answer",
      "Try 5: came to no result. It ran out of time, after 20 min",
    ]);
    expect(table.getAllByRole("columnheader", { name: "Tries" })).toHaveLength(2);
    // They are told apart by how the reviews went, not by their codebase.
    expect(table.getAllByRole("button", { expanded: true }).map(said)).toEqual([
      "Found some of the bugs1 pull request",
      "Not over yet1 pull request",
    ]);
    expect(table.queryByText("Bank")).toBeNull();
    expect(said(rowOf("Change bank/a"))).toContain("1 lines, no bug, since changed");
    expect(table.getByRole("link", { name: /failed/ }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/f",
    );
    expect(table.getByRole("link", { name: "Change shop/a" }).getAttribute("href")).toBe(
      "/reviews/evaluations/test?id=shop%2Fa",
    );
  });

  describe("with many bugs to find", () => {
    const bug = (id: string, more: Partial<Json<SoughtBug>> = {}): Json<SoughtBug> => ({
      id,
      caseId: "shop/a",
      severity: "medium",
      kind: "logic",
      reach: "change",
      title: `Bug ${id}`,
      tries: [{ trial: `t-${id}`, repeat: 1, found: true }],
      ...more,
    });
    const missed = (id: string) => [{ trial: `t-${id}`, repeat: 1, found: false }];
    const many = (more: Partial<Json<EvaluationDetail>> = {}) =>
      evaluationDetail({
        sought: [
          ...Array.from({ length: 9 }, (_, index) => bug(String(index))),
          bug("last", { tries: missed("last") }),
          bug("leak", { kind: "security", severity: "high", tries: missed("leak") }),
          bug("guess", {
            kind: "security",
            tries: [
              { trial: "g1", repeat: 1, found: true },
              { trial: "g2", repeat: 2, found: false },
            ],
          }),
        ],
        ...more,
      });
    const groups = () =>
      section(RESULTS)
        .getAllByRole("button")
        .filter((button) => button.hasAttribute("aria-expanded"))
        .map(said);
    const LOGIC = "LogicThe code works out the wrong thing.9 of 10 found";
    const SECURITY = "SecuritySomebody can see or do what they should not.1 of 3 found";
    const CLEAN = "Changes with nothing wrongHere a good review raises no false alarm.1 of 1 right";

    it("groups them by kind of problem, and what it found least comes first", async () => {
      const { user } = show(many());
      await screen.findByRole("heading", { name: RESULTS });
      expect(groups()).toEqual([SECURITY, LOGIC, CLEAN]);
      expect(screen.queryByRole("link", { name: "Bug leak" })).toBeNull();

      await user.click(button(/^Security/));
      expect(section(RESULTS).getAllByRole("listitem").map(said)).toEqual([
        "Bug leakHighIn “Change shop/a”Missed",
        "Bug guessMediumIn “Change shop/a”Found in 1 of 2",
      ]);
      expect(screen.getByRole("link", { name: "Bug leak" }).getAttribute("href")).toBe(
        "/reviews/evaluations/trial/t-leak",
      );
      // It leads to a review that shows what went wrong. Each try has a link of its own.
      expect(screen.getByRole("link", { name: "Bug guess" }).getAttribute("href")).toBe(
        "/reviews/evaluations/trial/g2",
      );
      expect(
        screen.getByRole("link", { name: "Bug guess, try 1: Found" }).getAttribute("href"),
      ).toBe("/reviews/evaluations/trial/g1");
      // So it is still open for whoever comes back.
      expect(where()).toContain("open=security");
      await user.click(button(/^Security/));
      expect(screen.queryByRole("link", { name: "Bug leak" })).toBeNull();
    });

    it("leaves the kinds where they are while it runs", async () => {
      show(many({ state: "running" }));
      await screen.findByRole("heading", { name: RESULTS });
      expect(groups()).toEqual([LOGIC, SECURITY, CLEAN]);
    });

    it("has only the reviews to show until one is over", async () => {
      show(
        evaluationDetail({
          state: "running",
          sought: [],
          cases: [pullRequest("shop/a")],
          cells: [cell("shop/a", { status: "waiting", seconds: null, planted: 0, found: 0 })],
        }),
      );
      await screen.findByRole("heading", { name: RESULTS });
      expect(groups()).toEqual(["Not over yet1 pull request"]);
      expect(screen.queryByRole("button", { name: "By kind of problem" })).toBeNull();
    });
  });

  it("says how long a review takes, by the size of the change", async () => {
    const { user } = show(
      evaluationDetail({
        result: result(SONNET, {
          times: [
            time(0, 99),
            time(100, 499, { reviews: 3, median: 50, most: null, longest: 90 }),
            time(5000, null, { reviews: 1, median: 300, most: null, longest: 300 }),
          ],
        }),
        cases: [pullRequest("shop/a", { seconds: 31 }), pullRequest("shop/b", { seconds: null })],
      }),
    );
    await screen.findByRole("heading", { name: "How long a review takes" });
    const times = section("How long a review takes");
    expect(times.getAllByRole("columnheader").map(said)).toEqual([
      "Under 100 lines",
      "100 to 499 lines",
      "5,000 lines or more",
    ]);
    expect(times.getAllByRole("cell").map(said)).toEqual([
      "24 s9 of 10 within 40 sLongest 1 min 5 s10 reviews",
      "50 sLongest 1 min 30 s3 reviews",
      "5 min1 review",
    ]);
    await user.click(button("By how the review went"));
    expect(said(rowOf("Change shop/a").lastElementChild!)).toBe("31 s");
    expect(said(rowOf("Change shop/b").lastElementChild!)).toBe("–");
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
    expect(screen.queryByRole("heading", { name: RESULTS })).toBeNull();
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

  it("says what its model was told, and leads to a report on it", async () => {
    show(evaluationDetail({ ...OPUS, instructions: { reviewer: ["r1", "r2"], judge: ["j1"] } }));
    await screen.findByRole("heading", { name: "A first look" });
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: "Report" }).getAttribute("href")).toBe(
      "/reviews/evaluations/reports/new?of=e1",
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
        .map((link) => link.getAttribute("aria-label")!.replaceAll("\u00a0", " ")),
    ).toEqual([
      "Try 1: graded 11 of 12 findings right, in 24 s",
      "Try 1: graded 3 of 3 findings right, in 24 s",
    ]);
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
    expect(screen.getAllByRole("menuitem").map(said)).toEqual([
      "Auto review",
      "Evaluator",
      "Evaluations",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Evaluations" }));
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
