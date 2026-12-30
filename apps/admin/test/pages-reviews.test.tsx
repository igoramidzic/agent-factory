// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ago,
  app,
  feedback,
  finding,
  HOUR,
  listed,
  MINUTE,
  overview,
  queue,
  queued,
  request,
  review,
  reviewDetail,
  reviewFailures,
  reviewUsage,
  scope,
  SECOND,
  tally,
} from "./answers";
import { setup, versions } from "./evaluation-answers";
import { lastDay, open, rowOf, said, section, where } from "./open";

const in30s = () => new Date(Date.now() + 30 * SECOND).toISOString();
/** What the page of a request says under this label. */
const fact = (label: string) => {
  const term = screen.queryByText(label, { selector: "dt" });
  return term ? said(term.nextElementSibling!) : undefined;
};

describe("the page of auto review", () => {
  /** What a number says under its label. */
  const number = (label: string) => said(screen.getByText(label).closest("div")!);
  const show = (
    more: Partial<NonNullable<ReturnType<typeof overview>["reviews"]["data"]>> = {},
  ) => {
    const now = overview();
    Object.assign(now.reviews.data!, more);
    return open("/reviews", {
      "/overview": now,
      "/reviews": listed(...[1, 2, 3, 4, 5, 6].map((number) => review(number))),
      "/evaluations/setup": setup({ instructions: { version: "r3", evaluations: 0 } }),
      "/evaluations/versions": versions,
    });
  };

  it("sums up what goes on, and leads to the pages that say more", async () => {
    show({
      stages: { reviewing: 2, ready: 250, lost: 1, settling: 0, retry: 0, held: 0, unwatched: 0 },
      readySince: ago(5.5 * MINUTE),
      reviewSeconds: 200,
      failed: 2,
    });
    expect(await screen.findByText(/^usually takes 3.min 20.s$/)).toBeTruthy();
    expect(number("Being reviewed")).toContain("2");
    expect(number("In line")).toMatch(/251.*longest wait/);
    expect(screen.getByRole("link", { name: "Given up" }).getAttribute("href")).toBe(
      "/reviews/all?filter=failed&open=true",
    );
    expect(await screen.findByRole("group", { name: "Reviews in the last 4 weeks" })).toBeTruthy();
    // Only the first few, and the list has the rest.
    expect(section("Latest reviews").getAllByRole("row")).toHaveLength(6);
    expect(screen.getByRole("link", { name: "All reviews" }).getAttribute("href")).toBe(
      "/reviews/all",
    );
    const uses = section("What auto review uses now").getAllByRole("definition").map(said);
    expect(uses).toEqual([
      "anthropic:claude-sonnet-5-6low effort",
      "28 Dec 2026 (2)r3",
      "Not tried yet",
    ]);
  });

  it("shows only its own trouble, and what to do about it", async () => {
    show({
      service: { running: false, lookedAt: ago(5.5 * HOUR), idle: false },
      medianSeconds: null,
      reviewSeconds: null,
    });
    await screen.findByRole("heading", { name: "One thing needs a look" });
    expect(
      screen.getByRole("link", { name: "Auto review is not running" }).getAttribute("href"),
    ).toBe("/reviews/queue");
    expect(number("From push to review")).toContain("no review last week");
  });

  it("begins with the choice of repositories while it watches nothing", async () => {
    show({ service: { running: false, lookedAt: null, idle: true } });
    await screen.findByRole("heading", { name: "Auto review watches nothing yet" });
    expect(screen.getByRole("link", { name: "Choose repositories" }).getAttribute("href")).toBe(
      "/reviews/settings",
    );
    expect(screen.queryByText("In line")).toBeNull();
  });
});

describe("the queue", () => {
  it("has a list for each stage, in the order of the line, with the reasons", async () => {
    open("/reviews/queue", {
      "/reviews/queue": queue({
        readySince: ago(12.5 * MINUTE),
        failed: 2,
        reviewSeconds: 200,
        stages: { reviewing: 2, ready: 250, lost: 1, settling: 1, retry: 1, held: 1, unwatched: 1 },
        rows: [
          queued(1, "reviewing", { startedAt: ago(85 * SECOND), attempts: 2 }),
          queued(8, "reviewing"),
          queued(2, "lost", { queuedAt: ago(40.5 * MINUTE), attempts: 1 }),
          queued(3, "ready", { queuedAt: ago(13.5 * MINUTE), again: true }),
          queued(4, "settling", { dueAt: in30s() }),
          queued(5, "retry", { dueAt: in30s(), attempts: 3, reason: "model" }),
          queued(6, "held", { scopeProblem: "no_access" }),
          queued(7, "unwatched", { scope: "old" }),
        ],
      }),
    });
    await screen.findByRole("heading", { name: /^Being reviewed\s*2$/ });
    expect(rowOf(/!1$/).textContent).toMatch(/1\smin\s2\d\ssFirst reviewTry 2 of 5$/);
    // Auto review does not store yet when it began.
    expect(rowOf(/!8$/).textContent).toMatch(/Being reviewedFirst review$/);
    const line = section(/^In line\s*251$/);
    expect(line.getAllByRole("link").map(({ textContent }) => textContent)).toEqual([
      "acme/shop !2",
      "acme/shop !3",
    ]);
    expect(rowOf(/!2$/).textContent).toMatch(/^1.*40 min ago.*Its process went away/);
    expect(rowOf(/!3$/).textContent).toMatch(/^2.*13 min ago.*A new push/);
    expect(line.getByText("and 249 others after these")).toBeTruthy();
    expect(rowOf(/!4$/).textContent).toMatch(/starts in \d+ s.*First review/);
    expect(rowOf(/!5$/).textContent).toMatch(
      /tries again in \d+ s.*The model gave no usable reviewafter 3 of 5 tries$/,
    );
    expect(rowOf(/!6$/).textContent).toContain("GitLab refuses the account in acme");
    expect(rowOf(/!7$/).textContent).toContain("old is no longer chosen");
  });

  it("says that nothing waits", async () => {
    open("/reviews/queue", { "/reviews/queue": queue() });
    expect(await screen.findByText(/^Nothing waits\. The last look/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Auto review is not running" })).toBeNull();
  });

  it("says that nobody works on it, and how to start the service", async () => {
    open("/reviews/queue", {
      "/reviews/queue": queue({
        service: { running: false, lookedAt: ago(5.5 * HOUR), idle: false },
      }),
    });
    expect(await screen.findByRole("heading", { name: "Auto review is not running" })).toBeTruthy();
    expect(screen.getAllByText("5 h ago").length).toBeGreaterThan(0);
    expect(screen.getByText("pnpm auto-review")).toBeTruthy();
  });
});

describe("the reviews", () => {
  it("say what was found, or why nothing was reviewed", async () => {
    const { user, asked } = open("/reviews/all", {
      "/reviews": listed(
        review(1),
        review(2, {
          status: "skipped",
          reason: "draft",
          open: { high: 0, medium: 0, low: 0 },
          fixed: 0,
          good: 0,
          closed: true,
        }),
        review(3, { open: { high: 0, medium: 0, low: 0 }, fixed: 0, good: 0 }),
      ),
    });
    await screen.findByRole("link", { name: /!1$/ });
    expect(rowOf(/!1$/).textContent).toContain("Reviewed");
    expect(rowOf(/!1$/).textContent).toContain("1 fixed");
    expect(rowOf(/!2$/).textContent).toContain("It is a draft");
    expect(rowOf(/!2$/).textContent).toContain("by sam · closed");
    expect(within(rowOf(/!3$/)).getAllByText("None").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "With findings" }));
    await user.click(screen.getByRole("checkbox", { name: "Only open requests" }));
    await waitFor(() =>
      expect(asked("/reviews").at(-1)!.query).toMatchObject({ filter: "findings", open: "true" }),
    );
    expect(where()).toBe("/reviews/all?filter=findings&open=true");
    expect(screen.getByRole("columnheader", { name: "3 requests" })).toBeTruthy();
  });

  it("can be those of one repository", async () => {
    const { asked } = open("/reviews/all?project=acme%2Fshop", { "/reviews": listed() });
    expect(await screen.findByRole("heading", { name: "Reviews in acme/shop" })).toBeTruthy();
    expect(asked("/reviews")[0]!.query.project).toBe("acme/shop");
    expect(await screen.findByText("No request fits these filters.")).toBeTruthy();
  });

  it("have a page each, with what was found and what became of it", async () => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({
        headSha: "f".repeat(40),
        stage: "settling",
        dueAt: in30s(),
        overview: "It is **fine**.",
        omitted: [{ path: "dist/a.js", why: "kind" }],
        findings: [
          finding({ title: "`total` can be null", problem: "See [this](https://evil.test)." }),
          finding({
            id: "f2",
            outcome: "fixed",
            title: "A typo",
            severity: "low",
            url: null,
            because: "The merged code has `total`.",
          }),
        ],
      }),
    });
    expect(await screen.findByRole("heading", { name: /^GitLab\s*acme\/shop !1$/ })).toBeTruthy();
    expect(screen.getByText("A merge request by sam.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Open on GitLab/ }).getAttribute("href")).toBe(
      request(1).url,
    );
    expect(screen.getByText("is not reviewed yet")).toBeTruthy();
    expect(screen.getByText(/^Starts/).textContent).toMatch(/Starts in \d+ s/);
    const open1 = section(/^1 open finding$/);
    expect(open1.getByRole("heading", { name: "total can be null" })).toBeTruthy();
    expect(open1.getByRole("listitem").textContent).toContain("a/B.java:12");
    expect(open1.getByRole("link", { name: /^Open the comment/ }).getAttribute("href")).toBe(
      request(1).url + "#note_9",
    );
    // A model wrote it after it had read the code of others: a link in it is only text.
    expect(open1.getByText("See [this](https://evil.test).")).toBeTruthy();
    const settled = section(/^1 settled finding$/);
    expect(settled.getByText("Fixed")).toBeTruthy();
    expect(settled.getByText(/^The merged code has/).textContent).toBe(
      "The merged code has total.",
    );
    expect(settled.getByText("It has no comment of its own on the code host.")).toBeTruthy();
    expect(screen.getByText("It is fine.")).toBeTruthy();
    expect(screen.getByText("dist/a.js").parentElement!.textContent).toContain(
      "Generated or binary",
    );
  });

  it.each([
    ["ready", "In line for a place"],
    ["lost", "In line for a place"],
    ["retry", /^Tries again in \d+\ss$/],
    ["held", "On hold, because its group cannot be reached"],
    ["unwatched", "On hold, because it is no longer chosen"],
  ] as const)("say what comes next for one that is %s", async (stage, text) => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({ headSha: "f".repeat(40), stage, dueAt: in30s() }),
    });
    await screen.findByText("In the queue");
    expect(fact("In the queue")).toMatch(text);
  });

  it.each([
    ["since when it goes on", true, /^Being reviewed for 1 min 2\d s$/],
    ["only that it goes on, without a stored start", false, /^Being reviewed$/],
  ])("tell what happens now from what happened on the last try: %s", async (_, stored, text) => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({
        status: "running",
        stage: "reviewing",
        reason: "model",
        attempts: 2,
        findings: [],
        reviewedSha: null,
        reviewedAt: null,
        startedAt: stored ? ago(85 * SECOND) : null,
      }),
    });
    await screen.findByText("The model gave no usable review on the last try.");
    expect(fact("State")).toMatch(text);
    expect(fact("Tries")).toBe("2 of 5");
    expect(fact("In the queue")).toBeUndefined();
  });

  it.each([
    {
      what: "how much of the time was the review",
      startedAt: "2026-03-02T10:07:40Z",
      text: "11 min, of which the review took 3 min 20 s",
    },
    { what: "only the whole time without a stored start", startedAt: null, text: "11 min" },
  ])("say $what", async ({ startedAt, text }) => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({ seconds: 660, startedAt, reviewedAt: "2026-03-02T10:11:00Z" }),
    });
    await screen.findByText("From push to review");
    expect(fact("From push to review")).toBe(text);
  });

  it("say of one that was put aside nothing about tries", async () => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({
        status: "skipped",
        reason: "nothing",
        attempts: 1,
        startedAt: ago(HOUR),
        reviewedSha: null,
        reviewedAt: null,
        seconds: null,
        findings: [],
      }),
    });
    expect(await screen.findByText("Nothing in it to review.")).toBeTruthy();
    expect(fact("Tries")).toBeUndefined();
  });

  it("say what happened to one that failed", async () => {
    open("/reviews/request/r1", {
      "/reviews/r1": reviewDetail({
        status: "failed",
        reason: "no_access",
        attempts: 5,
        findings: [],
        reviewedSha: null,
        reviewedAt: null,
        startedAt: ago(2.5 * HOUR),
      }),
    });
    expect(await screen.findByText("The code host refused it.")).toBeTruthy();
    expect(
      screen.getByText(
        /On GitLab it needs the Developer role\. It gets a new review with its next/,
      ),
    ).toBeTruthy();
    expect(fact("Tries")).toBe("5 of 5, the last one 2 h ago");
    expect(screen.queryByRole("heading", { name: "No findings" })).toBeNull();
  });
});

describe("the findings", () => {
  it("show what became of each, and can be narrowed down to that", async () => {
    const { user, asked } = open("/reviews/findings", {
      "/reviews/findings": {
        ...listed(finding({ outcome: "ignored" })),
        models: ["acme:large", "acme:small"],
      },
    });
    const card = within(
      (await screen.findByText("No answer", { selector: "li *" })).closest("li")!,
    );
    expect(card.getByRole("link", { name: /acme\/shop !1$/ }).getAttribute("href")).toBe(
      "/reviews/request/r1",
    );
    await user.click(screen.getByRole("combobox", { name: "What became of it" }));
    await user.click(screen.getByRole("option", { name: "Turned down" }));
    await waitFor(() => expect(asked("/reviews/findings").at(-1)!.query.outcome).toBe("rejected"));
    expect(card.getByTitle("The model that wrote it").textContent).toBe("acme:large");
    await user.click(screen.getByRole("combobox", { name: "Model" }));
    await user.click(screen.getByRole("option", { name: "acme:small" }));
    await waitFor(() => expect(asked("/reviews/findings").at(-1)!.query.model).toBe("acme:small"));
  });
});

describe("the feedback", () => {
  const stat = (label: string) =>
    [...screen.getByText(label, { selector: "dt" }).parentElement!.querySelectorAll("dd")].map(
      ({ textContent }) => textContent,
    );

  it("sums up what became of the findings, and what changed", async () => {
    open("/reviews/feedback", { "/reviews/feedback": feedback() });
    await screen.findByText("on 50 merged requests");
    expect(stat("Fixed")).toEqual(["80%", "80 of 100Up from 50%"]);
    expect(stat("Turned down")).toEqual(["14%", "14 of 100Down from 50%"]);
    expect(stat("No answer")).toEqual(["6%", "6 of 100Up from 0%"]);
    // Too few thumbs to tell.
    expect(stat("Thumbs up")).toEqual(["75%", "9 of 12 with thumbs56% before, too close to tell"]);
    expect(screen.getByText(/^3 more findings are on requests/)).toBeTruthy();
    expect(section(/^Why they were turned down$/).getByText("It is wrong")).toBeTruthy();
    const reactions = section(/^How people reacted$/);
    // One that the host's people added has no picture here.
    expect(reactions.getByText(":party_parrot:")).toBeTruthy();
    expect(reactions.getByText(/got 6 thumbs up and 1 down/)).toBeTruthy();
    const latest = section(/^The latest that were turned down$/);
    expect(latest.getByRole("listitem").textContent).toMatch(
      /Turned down.*👎2thumbs down.*1 answer.*It is wrong\. total is checked before\./,
    );
    expect(latest.getByRole("link", { name: "All of them" }).getAttribute("href")).toBe(
      "/reviews/findings?outcome=rejected",
    );
  });

  it("shows how it goes over time, also as tables", async () => {
    const { user } = open("/reviews/feedback", { "/reviews/feedback": feedback() });
    const chart = await screen.findByRole("group", { name: "What became of the findings" });
    chart.focus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(within(chart).getByRole("status").textContent).toBe(
      "Week of 14 Dec 2026: 48 Fixed, 0 Agreed, not fixed, 6 No answer, 6 Turned down, 2 Resolved without a word, 30 Merged requests",
    );
    const fixed = screen.getByRole("group", { name: "Fixed over time" });
    fixed.focus();
    await user.keyboard("{End}");
    // A week without findings has no share.
    expect(within(fixed).getByRole("status").textContent).toBe(
      "Week of 14 Dec 2026: 80% or between 68% and 88%, 48 of 60",
    );
    for (const button of screen.getAllByRole("button", { name: "Show as a table" }))
      await user.click(button);
    const rows = (name: string) =>
      within(screen.getByRole("table", { name }))
        .getAllByRole("row")
        .map(({ textContent }) => textContent);
    expect(rows("What became of the findings")).toEqual([
      "WhenFixedAgreed, not fixedNo answerTurned downResolved without a wordMerged requests",
      "Week of 21 Dec 2026000000",
      "Week of 14 Dec 202648066230",
      "Week of 7 Dec 202632008020",
      "Week of 30 Nov 2026000000",
    ]);
    expect(rows("Shares over time").slice(0, 3)).toEqual([
      "WhenFixedTurned downThumbs up",
      "Week of 21 Dec 2026–––",
      "Week of 14 Dec 202680% (68–88)10% (5–20)75% (47–91)",
    ]);
  });

  it("can be told apart and narrowed down, and keeps that in the address", async () => {
    const { user, asked } = open("/reviews/feedback?by=severity", {
      "/reviews/feedback": feedback(),
    });
    const compare = await screen.findByRole("table", { name: "Compare" });
    const rows = within(compare).getAllByRole("row");
    expect(rows[1]!.textContent).toContain("High70");
    expect(rows[1]!.textContent).toContain("90%10%0%–");
    // Its share says little.
    expect(within(rows[2]!).getByText("75%").className).toContain("muted");
    expect(within(rows[1]!).getByText("90%").className).not.toContain("muted");
    await user.click(within(compare).getByRole("button", { name: "Low" }));
    expect(where()).toBe("/reviews/feedback?by=severity&severity=low");
    await user.click(screen.getByRole("button", { name: "Repository" }));
    await user.click(screen.getByRole("button", { name: "26 weeks" }));
    await user.click(screen.getByRole("combobox", { name: "Instructions for the reviewer" }));
    await user.click(screen.getByRole("option", { name: "Since 1 Sept 2026" }));
    await waitFor(() =>
      expect(asked("/reviews/feedback").at(-1)!.query).toMatchObject({
        last: "26",
        unit: "week",
        by: "project",
        severity: "low",
        reviewer: "v1",
      }),
    );
  });

  it("goes down to days", async () => {
    const { user, asked } = open("/reviews/feedback", {
      "/reviews/feedback": ({ query: { unit } }) =>
        feedback(
          unit === "day"
            ? {
                unit,
                periods: ["2026-12-19", "2026-12-20", "2026-12-21"].map((start) => ({
                  start,
                  ...tally(20),
                })),
              }
            : {},
        ),
    });
    await user.click(await screen.findByRole("button", { name: "7 days" }));
    await screen.findByText(/^By the day of the merge/);
    expect(asked("/reviews/feedback").at(-1)!.query).toMatchObject({ last: "7", unit: "day" });
    const chart = screen.getByRole("group", { name: "What became of the findings" });
    chart.focus();
    await user.keyboard("{End}");
    expect(within(chart).getByRole("status").textContent).toMatch(/^Mon,? 21 Dec 2026: 20 Fixed/);
  });

  it("compares each model with the one before it, or with a chosen one", async () => {
    const model = (key: string | null, [from, to]: [string, string], fixed: number) => ({
      key,
      since: from + "T12:00:00Z",
      until: to + "T12:00:00Z",
      ...tally(100, { rejected: 100 - fixed }),
    });
    const { user } = open("/reviews/feedback", {
      // The rows stay as they are while others are on their way.
      "/reviews/feedback": feedback({
        by: "model",
        segments: listed(
          model("acme:3", ["2026-11-10", "2026-12-20"], 70),
          model("acme:2", ["2026-09-28", "2026-11-09"], 50),
          model("acme:1", ["2026-08-01", "2026-09-27"], 47),
          model(null, ["2026-07-30", "2026-07-30"], 10),
        ),
      }),
    });
    const compare = await screen.findByRole("table", { name: "Compare" });
    const rows = () =>
      within(compare)
        .getAllByRole("row")
        .slice(1)
        .map(({ textContent }) => textContent);
    expect(rows()).toEqual([
      "acme:310 Nov to 20 Dec 2026100" + "70%+20 points30%−20 points0%no change–",
      "acme:228 Sept to 9 Nov 2026100" + "50%+3, may be chance50%−3, may be chance0%no change–",
      // Nobody can say what was before the first.
      "acme:11 Aug to 27 Sept 202610047%53%0%–",
      "Not known30 Jul 202610010%90%0%–",
    ]);
    const change = within(compare).getByText("+20 points");
    expect(change.getAttribute("title")).toBe("50% with acme:2");
    expect(change.className).toBe(within(compare).getByText("−20 points").className);
    await user.click(screen.getByRole("combobox", { name: "Compare models with" }));
    await user.click(screen.getByRole("option", { name: "Against acme:1" }));
    expect(where()).toBe("/reviews/feedback?against=acme%3A1");
    expect(rows()[0]).toContain("70%+23 points");
    expect(rows()[2]).toContain("47%53%");
    await user.click(screen.getByRole("button", { name: "Severity" }));
    expect(where()).toBe("/reviews/feedback?against=acme%3A1&by=severity");
    expect(rows()[0]).toContain("acme:3");
  });

  it.each([
    ["", "No request with a finding was merged in this time."],
    ["?severity=low", "No finding on a merged request fits these filters."],
  ])("says that there is none yet: %s", async (query, text) => {
    open("/reviews/feedback" + query, {
      "/reviews/feedback": feedback({
        periods: [{ start: "2026-12-21", ...tally(0) }],
        before: tally(0),
        waiting: 1,
      }),
    });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText(/^1 more finding is on requests/)).toBeTruthy();
  });

  it.each([
    ["project", { key: "acme/shop" }, "acme/shop", "q=acme%2Fshop"],
    ["model", { key: "acme:large" }, "acme:large", "model=acme%3Alarge"],
    [
      "reviewer",
      { key: "v1", since: "2026-09-01T12:00:00.000Z" },
      "Since 1 Sept 2026",
      "reviewer=v1",
    ],
  ] as const)("leads to one %s", async (by, segment, name, filter) => {
    const rows = [segment, { key: null }].map((one) => ({
      since: ago(0),
      until: ago(0),
      ...tally(20),
      ...one,
    }));
    const { user } = open("/reviews/feedback?by=" + by, {
      "/reviews/feedback": feedback({ by, segments: { total: 30, rows } }),
    });
    const compare = within(await screen.findByRole("table", { name: "Compare" }));
    expect(compare.getByText("Not known")).toBeTruthy();
    expect(screen.getByText("The 2 with the most findings, of 30.")).toBeTruthy();
    await user.click(compare.getByRole("button", { name }));
    expect(where()).toBe(`/reviews/feedback?by=${by}&${filter}`);
  });
});

describe("the usage of auto review", () => {
  it("counts reviews, findings and whom they reached", async () => {
    const { user, asked } = open("/reviews/usage");
    // Those without anything new to read are reviews as well.
    expect((await screen.findByText(/^on 7 requests/)).parentElement!.textContent).toBe(
      "Reviews10on 7 requestsNone in the time before",
    );
    expect(screen.getByText(/^67% of the reviews had one/)).toBeTruthy();
    expect(screen.getByText(/^opened requests in 2 repositories/)).toBeTruthy();
    expect(screen.getByText(/^101K for each review/)).toBeTruthy();
    expect(await lastDay(user, "Reviews")).toBe(
      "Mon, 2 Mar 2026: 6 With findings, 3 Nothing found, 1 Nothing new to read, 2 Failed",
    );
    expect(await lastDay(user, "Findings")).toBe("Mon, 2 Mar 2026: 2 High, 5 Medium, 4 Low");
    expect(await lastDay(user, "From the push to the review")).toMatch(/19 of 20 within$/);
    expect(screen.getByText("Reviewed").closest("li")!.textContent).toMatch(/80%8$/);
    expect(screen.getByText("Every try failed").closest("li")!.textContent).toMatch(/10%1$/);
    expect(screen.getByText("7 requests, 11 findings").closest("li")!.textContent).toMatch(
      /10 reviews$/,
    );
    expect(screen.getByText("large").closest("li")!.textContent).toMatch(
      /1\.1 findings for each review, half within 3\smin, 909K tokens/,
    );
    await user.click(screen.getByRole("button", { name: "12 weeks" }));
    await waitFor(() =>
      expect(asked("/reviews/usage").at(-1)!.query).toMatchObject({ last: "12", unit: "week" }),
    );
  });

  it("says nothing about tokens that were not kept, and what there is none of", async () => {
    const { totals, before } = reviewUsage();
    const { user } = open("/reviews/usage", {
      "/reviews/usage": ({ query }) =>
        reviewUsage({
          totals: query.last === "7" ? before : { ...totals, tokens: null },
          covered: [],
          repositories: listed(),
          models: [],
        }),
    });
    expect(await screen.findByText("Not kept for these reviews")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Tokens" })).toBeNull();
    expect(screen.getByText("No request was merged or closed in this time.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    expect(await screen.findByText("Auto review had nothing to do in this time.")).toBeTruthy();
  });
});

describe("the failures of auto review", () => {
  it("say how many there were, why, where, and what became of them", async () => {
    const { user } = open("/reviews/failures", { "/reviews/failures": reviewFailures() });
    expect((await screen.findByText(/^10 of 20 reviews/)).textContent).toBe(
      "10 of 20 reviewsUp from 2%",
    );
    expect(screen.getByText("250K went to tries without a result")).toBeTruthy();
    expect(await lastDay(user, "Reviews that did not go smoothly")).toBe(
      "Mon, 2 Mar 2026: 10 Gave up, 2 Done on another try, 1 Cut short by a push, 3 Done at once",
    );
    const cause = (name: string) =>
      screen.getByText(name, { selector: "li *" }).closest("li")!.textContent;
    expect(cause("The model gave no usable review")).toMatch(
      /^14.*Gave up 10 times, in 1 repository, last 2 h ago/,
    );
    expect(cause("The code host did not answer")).toMatch(/^1.*Another try helped/);
    expect(screen.getByText("50% of 20 reviews").closest("li")!.textContent).toMatch(/10$/);
    const rows = within(section(/^The last ones it gave up on$/).getByRole("table"))
      .getAllByRole("row")
      .slice(1);
    expect(
      rows.map(
        ({ textContent }) => /Reviewed after another push|No review yet/.exec(textContent)![0],
      ),
    ).toEqual(["Reviewed after another push", "No review yet"]);
  });

  it("say that there were none", async () => {
    const quiet = { done: 0, recovered: 0, failed: 0, superseded: 0 };
    const { user } = open("/reviews/failures", {
      "/reviews/failures": ({ query }) =>
        reviewFailures({
          totals: { ...quiet, done: query.last === "7" ? 0 : 5 },
          before: quiet,
          reasons: [],
          repositories: listed(),
          tokens: null,
          latest: [],
        }),
    });
    expect(await screen.findByText("No try failed in this time.")).toBeTruthy();
    expect(screen.getByText("It did not give up on any review in this time.")).toBeTruthy();
    expect(screen.queryByText("The last ones it gave up on")).toBeNull();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    expect(await screen.findByText("No review ended in this time.")).toBeTruthy();
  });
});

describe("what auto review watches", () => {
  it("says which groups it cannot get at, and lists the repositories in them", async () => {
    const { user } = open("/reviews/repositories", {
      "/reviews/watched": {
        service: { running: true, lookedAt: ago(SECOND) },
        scopes: [
          scope(),
          scope({ id: "s2", name: "secret", problem: "no_access" }),
          scope({ id: "s3", name: "big", provider: "github", problem: "unreachable" }),
          scope({ id: "s4", name: "old", watched: false }),
        ],
      },
      "/reviews/projects": listed({
        provider: "gitlab",
        project: "acme/shop",
        scope: "acme",
        open: 5,
        failed: 0,
        reviewed: 9,
        findings: 14,
        lastAt: null,
      }),
      "/reviews": listed(review(1)),
    });
    const row = (name: string) => screen.getByText(name).closest("tr")!.textContent;
    await screen.findByText("secret");
    expect(row("secret")).toContain(
      "GitLab refuses its account. Give it the Developer role there.",
    );
    expect(row("big")).toContain("GitHub did not answer the last look");
    expect(row("old")).toContain("No longer watched");
    const project = await screen.findByRole("link", { name: "acme/shop" });
    expect(project.closest("tr")!.textContent).toContain("Never");
    await user.click(project);
    expect(where()).toBe("/reviews/all?project=acme%2Fshop");
    expect(app.gitlabUrl).toBeTruthy();
  });
});
