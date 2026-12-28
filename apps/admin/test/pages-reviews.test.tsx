// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ago,
  app,
  finding,
  HOUR,
  listed,
  MINUTE,
  queue,
  queued,
  request,
  review,
  reviewDetail,
  scope,
  SECOND,
} from "./answers";
import { open, where } from "./open";

const rowOf = (name: RegExp) => screen.getByRole("link", { name }).closest("tr")!;
const section = (name: RegExp) => within(screen.getByRole("heading", { name }).closest("section")!);
const in30s = () => new Date(Date.now() + 30 * SECOND).toISOString();
/** What the page of a request says under this label, without its non-breaking spaces. */
const fact = (label: string) =>
  screen
    .queryByText(label, { selector: "dt" })
    ?.nextElementSibling!.textContent.replaceAll("\u00a0", " ");

describe("the queue", () => {
  it("has a list for each stage, in the order of the line, with the reasons", async () => {
    open("/reviews", {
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
    expect(screen.getByText("one usually takes 3 min 20 s")).toBeTruthy();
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
    expect(screen.getByText("the longest wait is").textContent).toBeTruthy();
    expect(rowOf(/!4$/).textContent).toMatch(/starts in \d+ s.*First review/);
    expect(rowOf(/!5$/).textContent).toMatch(
      /tries again in \d+ s.*The model gave no usable reviewafter 3 of 5 tries$/,
    );
    expect(rowOf(/!6$/).textContent).toContain("GitLab refuses the account in acme");
    expect(rowOf(/!7$/).textContent).toContain("old is no longer chosen");
    expect(screen.getByRole("link", { name: "Given up" }).getAttribute("href")).toBe(
      "/reviews/all?filter=failed&open=true",
    );
  });

  it("says that nothing waits", async () => {
    open("/reviews", { "/reviews/queue": queue({ medianSeconds: null, reviewSeconds: null }) });
    expect(await screen.findByText(/^Nothing waits\. The last look/)).toBeTruthy();
    expect(screen.getByText("No review in the last week")).toBeTruthy();
    expect(screen.queryByText(/usually takes/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Auto review is not running" })).toBeNull();
  });

  it("says that nobody works on it, and how to start the service", async () => {
    open("/reviews", {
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
          finding({ id: "f2", state: "fixed", title: "A typo", severity: "low", url: null }),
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
  const week = (week: string, fixed: number) => ({
    week,
    fixed,
    dismissed: 2,
    open: 1,
    left: 1,
    good: 5,
    bad: 1,
  });

  it("show what became of them, week by week and one by one", async () => {
    const { user, asked } = open("/reviews/findings", {
      "/reviews/weeks": [week("2026-03-02", 4), week("2026-03-09", 8)],
      "/reviews/findings": listed(finding({ outcome: "left" })),
    });
    expect(await screen.findByText("12 settled by a commit")).toBeTruthy();
    expect(screen.getByText("60%")).toBeTruthy();
    const chart = screen.getByRole("group", { name: "Findings by week" });
    chart.focus();
    await user.keyboard("{ArrowLeft}");
    expect(within(chart).getByRole("status").textContent).toBe(
      "Week of 9 Mar 2026: 8 Fixed, 2 Dismissed, 2 Open, or left open",
    );
    await user.keyboard("{Home}");
    expect(within(chart).getByRole("status").textContent).toContain("Week of 2 Mar 2026: 4 Fixed");
    await user.keyboard("{Escape}");
    expect(within(chart).getByRole("status").textContent).toBe("");
    await user.click(screen.getByRole("button", { name: "Show as a table" }));
    const rows = within(screen.getByRole("table", { name: "Findings by week" })).getAllByRole(
      "row",
    );
    expect(rows.map(({ textContent }) => textContent)).toEqual([
      "WhenFixedDismissedOpen, or left open",
      "Week of 9 Mar 2026822",
      "Week of 2 Mar 2026422",
    ]);
    const card = within(
      (await screen.findByText("Left open", { selector: "li *" })).closest("li")!,
    );
    expect(card.getByRole("link", { name: /acme\/shop !1$/ }).getAttribute("href")).toBe(
      "/reviews/request/r1",
    );
    await user.click(screen.getByRole("combobox", { name: "What became of it" }));
    await user.click(screen.getByRole("option", { name: "Dismissed" }));
    await waitFor(() => expect(asked("/reviews/findings").at(-1)!.query.outcome).toBe("dismissed"));
  });
});

describe("what auto review watches", () => {
  it("says which groups it cannot get at, and lists the repositories in them", async () => {
    const { user } = open("/reviews/watched", {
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
