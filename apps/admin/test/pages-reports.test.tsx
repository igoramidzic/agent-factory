// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ago, going, HOUR, listed } from "./answers";
import {
  chatContent,
  chatPreview,
  chatRef,
  chatSetup,
  evaluationRow as chatRow,
  FAST_NAME,
  judgesRow,
  latestChats,
  savedChatReport,
  SLOW,
  SLOW_NAME,
} from "./chat-answers";
import {
  evaluationList,
  evaluationRef,
  evaluationRow,
  HAIKU,
  latestReviews,
  OPUS,
  preview,
  ranked,
  released,
  reportRef,
  reviewContent,
  runner,
  savedReport,
  setup,
  versions,
} from "./evaluation-answers";
import { Failure, open, said, section, where as address } from "./open";

const REPORTS = "/reviews/evaluations/reports";
const CHAT_REPORTS = "/chats/evaluations/reports";

const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/evaluations/runner": runner(),
    "/evaluations/setup": setup(),
    "/evaluations/versions": versions,
    "/chat-evaluations/runner": { state: "ready", atOnce: 4, said: [] },
    "/chat-evaluations/setup": chatSetup(),
    ...more,
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const link = (name: string | RegExp) => screen.getByRole("link", { name });
/** Commas may be written either way. */
const where = () => address()!.replaceAll("%2C", ",");
const main = () => within(screen.getByRole("main"));
const decision = (question: string) =>
  said(section(question).getByText(/./, { selector: "h3 + p" }));

/** What a download is called, and what is in it. */
function catchFiles() {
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
  onTestFinished(() => click.mockRestore());
  return files;
}

describe("the reports", () => {
  it("say what each is about and what it says, below whether the latest changes were evaluated", async () => {
    visit(REPORTS, {
      "/evaluations/latest": latestReviews({ state: "evaluated", report: null }),
      "/evaluations/reports": listed(
        savedReport({
          id: "p2",
          name: "Model for January",
          createdBy: "Ada",
          evaluations: ["e1", "e0"],
          content: reviewContent.two(),
        }),
        savedReport(),
      ),
    });
    await screen.findByRole("heading", { name: "Saved reports" });
    expect(document.title).toBe("Reports on auto review · Agent Factory admin");
    const latest = screen.getByRole("heading", {
      name: "The latest instructions of auto review have been evaluated",
    });
    expect(said(latest.parentElement!)).toContain(
      "Claude Sonnet 5.6 (low) reviewed all 59 test pull requests with them. There is no report on it yet.",
    );
    expect(link("Make a report").getAttribute("href")).toBe(`${REPORTS}/new?of=e1`);

    const [named, other] = section("Saved reports").getAllByRole("listitem");
    expect(within(named!).getByRole("link").getAttribute("href")).toBe(`${REPORTS}/p2`);
    expect(said(named!)).toBe(
      "Model for JanuaryClaude Opus 5.6 beside Claude Sonnet 5.6. Compares 2 evaluationsSaved 2 h ago by AdaWhich one reviews better?Claude Opus 5.6What is not the same in them?The model",
    );
    expect(said(other!)).toMatch(
      /^Auto review with Claude Sonnet 5\.6 \(low\)On one evaluationSaved 2 h ago/,
    );
    expect(link("New report").getAttribute("href")).toBe(`${REPORTS}/new`);
  });

  it("have as many on a page as the server hands out", async () => {
    const { asked } = visit(`${REPORTS}?page=2`, {
      "/evaluations/reports": { total: 25, rows: [savedReport()] },
    });
    await screen.findByRole("heading", { name: "Saved reports" });
    expect(asked("/evaluations/reports")[0]!.query).toEqual({ skip: "10" });
    expect(screen.getByText("11–20 of 25")).toBeTruthy();
  });

  it("say what one is while there is none", async () => {
    visit(REPORTS, { "/evaluations/reports": listed() });
    expect(await screen.findByRole("heading", { name: "There is no report yet" })).toBeTruthy();
    expect(link("Make the first one").getAttribute("href")).toBe(`${REPORTS}/new`);
  });

  it("are kept for the chats as well, by themselves", async () => {
    visit(CHAT_REPORTS, {
      "/chat-evaluations/latest": latestChats(),
      "/chat-evaluations/reports": listed(savedChatReport()),
    });
    const [report] = await waitFor(() => section("Saved reports").getAllByRole("listitem"));
    expect(said(report!)).toContain(`Chats with ${FAST_NAME}`);
    expect(said(report!)).toContain("Does everything work?No");
    expect(within(report!).getByRole("link").getAttribute("href")).toBe(`${CHAT_REPORTS}/p1`);
    expect(document.title).toBe("Reports on the chats · Agent Factory admin");
    expect(link("Open the report").getAttribute("href")).toBe(`${CHAT_REPORTS}/p1`);
  });
});

describe("a new report", () => {
  const at = `${REPORTS}/new`;
  const evaluations = [
    { ...evaluationRef({ id: "e1", createdAt: "2026-12-28T12:00:00.000Z" }), shared: 10 },
    {
      ...evaluationRef({
        ...OPUS,
        id: "e2",
        name: "",
        createdAt: "2026-12-24T12:00:00.000Z",
        finished: false,
      }),
      shared: 1,
    },
    {
      ...evaluationRef({
        id: "e0",
        name: "The first",
        instructions: { reviewer: ["r1"], judge: ["j1"] },
        createdAt: "2026-12-20T12:00:00.000Z",
      }),
      shared: 0,
    },
  ];
  /** The server reports on what it is asked for, or on the newest one. */
  const show = (address = at, more: Parameters<typeof preview>[0] = {}, answers = {}) =>
    visit(address, {
      "/evaluations/preview": ({ query }) => {
        const chosen = query.of ? query.of.split(",") : ["e1"];
        const content =
          chosen.length === 1
            ? reviewContent.one()
            : chosen.length === 2
              ? reviewContent.two()
              : reviewContent.more();
        return preview({ evaluations, chosen, content, ...more });
      },
      ...answers,
    });
  const options = async (user: ReturnType<typeof open>["user"], name: string) => {
    await user.click(await screen.findByRole("combobox", { name }));
    return within(await screen.findByRole("listbox"));
  };

  it("begins with how well the model reviews, and has what that rests on below", async () => {
    show();
    const name = "Auto review with Claude Sonnet 5.6 (low)";
    const article = within(await screen.findByRole("article", { name }));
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
    expect(link("Check some of its grades").getAttribute("href")).toBe(
      "/reviews/evaluations/grading?filter=sample&evaluation=e1",
    );
    await user.click(button("Close all"));
    expect(open()).toEqual([]);
  });

  it("is on any evaluation, and compares up to four", async () => {
    const { user, asked } = show();
    const last = () => asked("/evaluations/preview").at(-1)!.query;
    let list = await options(user, "Report on");
    expect(list.getAllByRole("group").map(said)).toEqual([
      "instructions of 28 Dec 2026A first lookClaude Sonnet 5.6 (low), 28 DecClaude Opus 5.6 (low)24 Dec, not finished",
      "instructions of 20 Dec 2026The firstClaude Sonnet 5.6 (low), 20 Dec",
    ]);
    await user.keyboard("{Escape}");
    // It says beforehand what there would be to compare. Nothing is compared with itself.
    list = await options(user, "Compare with");
    expect(list.getAllByRole("option").map(said)).toEqual([
      "Claude Opus 5.6 (low)24 Dec, not finished, 1 pull request in common",
      "The firstClaude Sonnet 5.6 (low), 20 Dec, nothing in common",
    ]);
    await user.click(list.getByRole("option", { name: /^The first/ }));
    await screen.findByRole("article", { name: "Claude Opus 5.6 beside Claude Sonnet 5.6" });
    expect(where()).toBe(`${at}?of=e1,e0`);
    expect(last()).toEqual({ of: "e1,e0" });
    expect(decision("Which one reviews better?")).toBe("Claude Opus 5.6");
    expect(section("Side by side").getAllByRole("row").map(said).slice(0, 2)).toEqual([
      "Claude Sonnet 5.6Claude Opus 5.6Difference",
      "Score80888 points more",
    ]);

    list = await options(user, "Compare with");
    await user.click(list.getByRole("option", { name: /^Claude Opus/ }));
    await screen.findByRole("article", {
      name: "Claude Opus 5.6, Claude Sonnet 5.6 and Claude Haiku 5.5 compared",
    });
    expect(where()).toBe(`${at}?of=e1,e0,e2`);
    // All are in it now.
    expect(screen.queryByRole("combobox", { name: "Compare with" })).toBeNull();
    await user.click(button("Leave out the first evaluation"));
    await waitFor(() => expect(where()).toBe(`${at}?of=e0,e2`));
    // Another one in the place of the first.
    list = await options(user, "Report on");
    expect(list.queryByRole("option", { name: /^Claude Opus/ })).toBeNull();
    await user.click(list.getByRole("option", { name: /^A first look/ }));
    await waitFor(() => expect(where()).toBe(`${at}?of=e1,e2`));
    await user.click(button("Leave out the second evaluation"));
    await waitFor(() => expect(where()).toBe(`${at}?of=e1`));
    expect(screen.queryByRole("button", { name: /^Leave out/ })).toBeNull();
  });

  it("goes by targets that anybody can change, if it is about new instructions", async () => {
    let targets = released().targets;
    const { user, asked } = visit(`${at}?of=e1,e0`, {
      "/evaluations/preview": () =>
        preview({ chosen: ["e1", "e0"], content: reviewContent.two(released({ targets })) }),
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

  it("has no targets if it is about another model", async () => {
    show(`${at}?of=e1,e0`);
    await screen.findByRole("article");
    expect(screen.queryByRole("button", { name: "Targets" })).toBeNull();
  });

  it("is saved under a name, and then shown as it was saved", async () => {
    let tries = 0;
    const { user, asked } = show(
      `${at}?of=e1,e0`,
      {},
      {
        "POST /evaluations/reports": () =>
          tries++ ? { id: "p7" } : new Failure(500, { message: "The database is gone." }),
        "/evaluations/reports/p7": savedReport({
          id: "p7",
          name: "Model for January",
          evaluations: ["e1", "e0"],
          content: reviewContent.two(),
        }),
      },
    );
    await user.click(await screen.findByRole("button", { name: "Save the report" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Save this report?" }));
    const name = dialog.getByRole("textbox", { name: "Name" });
    // Without a name, it is called this.
    expect(name.getAttribute("placeholder")).toBe("Claude Opus 5.6 beside Claude Sonnet 5.6");
    await user.type(name, " Model for January {Enter}");
    expect(await dialog.findByText("The database is gone.")).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(where()).toBe(`${REPORTS}/p7`));
    expect(await screen.findByRole("article", { name: "Model for January" })).toBeTruthy();
    expect(asked("/evaluations/reports").at(-1)!.body).toEqual({
      evaluations: ["e1", "e0"],
      name: "Model for January",
    });
  });

  it("cannot be saved while an evaluation still runs", async () => {
    show(at, { running: true });
    expect(await screen.findByText(/^This evaluation is still running/)).toBeTruthy();
    expect(button("Save the report")).toHaveProperty("disabled", true);
  });

  it("says that one of those compared still runs", async () => {
    show(`${at}?of=e1,e2`, { running: true });
    expect(await screen.findByText(/^One of these evaluations is still running/)).toBeTruthy();
  });

  it("tells of one that was saved on the same evaluation", async () => {
    show(at, { saved: [reportRef({ id: "p3", createdBy: "Ada" })] });
    const before = await screen.findByRole("link", { name: "a saved report" });
    expect(before.getAttribute("href")).toBe(`${REPORTS}/p3`);
    expect(said(before.parentElement!)).toContain("from 2 h ago by Ada. Save another one if");
  });

  it.each([
    ["e2", "This evaluation has no result yet."],
    ["e1,e2", /^One of these evaluations has no result yet/],
  ])("waits for the first result: %s", async (of, text) => {
    show(`${at}?of=${of}`, { content: null });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save the report" })).toBeNull();
    // Somebody can choose others all the same.
    expect(await screen.findByRole("combobox", { name: "Report on" })).toBeTruthy();
  });

  it("takes an evaluation first", async () => {
    show(at, { evaluations: [], chosen: [], content: null });
    expect(
      await screen.findByRole("heading", { name: "There is nothing to report on yet" }),
    ).toBeTruthy();
    expect(link("Start an evaluation").getAttribute("href")).toBe("/reviews/evaluations/new");
  });

  it("is made of the chats in the same way", async () => {
    const { user, asked } = visit(`${CHAT_REPORTS}/new`, {
      "/chat-evaluations/preview": ({ query }) => {
        const chosen = query.of ? query.of.split(",") : ["r1"];
        return chatPreview({
          evaluations: [
            chatRef(),
            chatRef({ id: "r2", name: "Later", model: SLOW, finished: false }),
            { ...chatRef({ id: "r3", name: "Much earlier" }), shared: 0 },
          ],
          chosen,
          content: chosen.length > 1 ? chatContent.two() : chatContent.one(),
        });
      },
      "POST /chat-evaluations/reports": { id: "p8" },
      "/chat-evaluations/reports/p8": savedChatReport({ id: "p8" }),
    });
    expect(await screen.findByRole("heading", { name: `Chats with ${FAST_NAME}` })).toBeTruthy();
    expect(decision("Does everything work?")).toBe("No");
    expect(decision("How well does it handle long chats?")).toBe("It gets 50% of them right");
    expect(decision("Can the grades be trusted?")).toMatch(/^It is right about 85%/);
    const list = await options(user, "Compare with");
    expect(list.getByRole("option", { name: /Much earlier.*nothing in common/ })).toBeTruthy();
    await user.click(list.getByRole("option", { name: /Later.*not finished/ }));
    expect(
      await screen.findByRole("heading", { name: `${SLOW_NAME} beside ${FAST_NAME}` }),
    ).toBeTruthy();
    expect(where()).toBe(`${CHAT_REPORTS}/new?of=r1,r2`);
    await user.click(button("Save the report"));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(where()).toBe(`${CHAT_REPORTS}/p8`));
    expect(asked("/chat-evaluations/reports")[0]!.body).toEqual({
      evaluations: ["r1", "r2"],
      name: "",
    });
  });

  it.each([
    ["/reviews/evaluations/report?of=e1", `${at}?of=e1`],
    ["/reviews/evaluations/compare?of=e1&with=e0", `${at}?of=e1,e0`],
    ["/reviews/evaluations/compare", at],
  ])("is where links to the two pages before it lead: %s", async (old, now) => {
    show(old);
    await screen.findByRole("article");
    expect(where()).toBe(now);
  });

  it("is where those of the chats lead as well", async () => {
    visit("/chats/evaluations/compare?of=r2&with=r1", {
      "/chat-evaluations/preview": chatPreview(),
    });
    await screen.findByRole("article");
    expect(where()).toBe(`${CHAT_REPORTS}/new?of=r2,r1`);
  });
});

describe("a saved report", () => {
  const show = (more: Parameters<typeof savedReport>[0] = {}) =>
    visit(`${REPORTS}/p1`, {
      "/evaluations/reports/p1": savedReport({ createdAt: "2026-12-30T12:00:00.000Z", ...more }),
    });

  it("says when it is from and what it is on, and that it stays so", async () => {
    show({
      name: "Model for January",
      createdBy: "Ada",
      evaluations: ["e1", "e0"],
      content: reviewContent.two(),
      gone: ["e0"],
    });
    const article = await screen.findByRole("article", { name: "Model for January" });
    expect(document.title).toBe("Model for January · Agent Factory admin");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Report of 30 Dec 2026");
    const about = main().getByText(/^Saved/);
    expect(said(about)).toMatch(
      /^Saved .+ by Ada, on Claude Opus 5\.6 \(low\) and Claude Sonnet 5\.6 \(low\) \(deleted since\)\. Its numbers stay as they were then\.$/,
    );
    expect(
      within(about)
        .getAllByRole("link")
        .map((one) => one.getAttribute("href")),
    ).toEqual(["/reviews/evaluations/e1"]);
    // On paper, this has to say it.
    expect(said(article)).toContain("Claude Opus 5.6 beside Claude Sonnet 5.6. Evaluation");
    expect(said(article)).toContain("Saved on 30 Dec 2026.");
    // One of the two is gone, so nobody can look at it afresh.
    expect(screen.queryByRole("link", { name: "Compare with others" })).toBeNull();
    // Nobody can change or delete it.
    expect(screen.queryByRole("button", { name: /Delete|Save the report|Targets/ })).toBeNull();
  });

  it("leads on to a comparison with others, and nowhere out of itself", async () => {
    const { user } = show();
    expect(
      (await screen.findByRole("link", { name: "Compare with others" })).getAttribute("href"),
    ).toBe(`${REPORTS}/new?of=e1`);
    await user.click(button("Open all"));
    expect(within(screen.getByRole("article")).queryAllByRole("link")).toEqual([]);
  });

  it("has no room for others beside four", async () => {
    const [one, ...others] = ranked().ranked;
    show({
      evaluations: ["e1", "e0", "e2", "e3"],
      content: reviewContent.more(
        ranked({
          ranked: [one!, ...others, { ...one!, evaluation: { ...one!.evaluation, id: "e3" } }],
          some: [],
        }),
      ),
    });
    await screen.findByRole("article");
    expect(screen.queryByRole("link", { name: "Compare with others" })).toBeNull();
  });

  it("is saved as Markdown, and printed under the name of its model", async () => {
    const files = catchFiles();
    const printed: string[] = [];
    vi.stubGlobal("print", () => printed.push(document.title));
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Markdown" }));
    expect(files.map(({ name }) => name)).toEqual([
      "auto-review-claude-sonnet-5-6-low-28-dec-2026.md",
    ]);
    expect(await files[0]!.blob.text()).toMatch(
      /^# Auto review with Claude Sonnet 5\.6 \(low\)\n\n[^]*Saved on 30 Dec 2026\.\n[^]*\n## How well does it review\?\n\n\*\*It finds 91% of the bugs\.\*\* /,
    );
    const title = document.title;
    await user.click(button("Save as PDF"));
    expect(printed).toEqual(["auto-review-claude-sonnet-5-6-low-28-dec-2026"]);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(title);
  });

  it("is a file of its own name, if it has one", async () => {
    const files = catchFiles();
    const { user } = show({ name: "Model for January" });
    await user.click(await screen.findByRole("button", { name: "Markdown" }));
    expect(files[0]!.name).toBe("model-for-january.md");
  });

  it("may not be there", async () => {
    visit(`${REPORTS}/p1`, {
      "/evaluations/reports/p1": new Failure(404, { message: "There is no such report." }),
    });
    expect(await screen.findByText("There is no such report.")).toBeTruthy();
  });

  it("is there for the chats as well", async () => {
    visit(`${CHAT_REPORTS}/p1`, {
      "/chat-evaluations/reports/p1": savedChatReport({
        evaluations: ["r2", "r1", "r3"],
        content: chatContent.more(),
      }),
    });
    await screen.findByRole("article", {
      name: `${SLOW_NAME}, ${FAST_NAME} and Claude Haiku 5.5 compared`,
    });
    expect(link("Compare with others").getAttribute("href")).toBe(
      `${CHAT_REPORTS}/new?of=r2,r1,r3`,
    );
  });
});

describe("evaluations in their list", () => {
  it("can be chosen for a report, up to four", async () => {
    const judge = { kind: "judges", ...HAIKU, effort: null, judge: null } as const;
    const { user } = visit("/reviews/evaluations", {
      "/evaluations": evaluationList(
        [],
        ...["One", "Two", "Three", "Four", "Five"].map((name, at) =>
          evaluationRow({ id: `e${at + 1}`, name }),
        ),
        evaluationRow({ ...judge, id: "j1", name: "Can it grade?" }),
        evaluationRow({
          id: "e9",
          name: "Nothing yet",
          state: "stopped",
          trials: { waiting: 3, running: 0, done: 0, failed: 0 },
        }),
      ),
    });
    const box = (name: string) => screen.getByRole("checkbox", { name: `Choose ${name}` });
    await screen.findByRole("checkbox", { name: "Choose One" });
    // A judge has no such report, and neither has one without a review.
    expect(screen.getAllByRole("checkbox")).toHaveLength(5);
    expect(screen.queryByText(/chosen\./)).toBeNull();
    await user.click(box("Two"));
    expect(said(screen.getByText("1 evaluation chosen.").parentElement!)).toBe(
      "1 evaluation chosen. Choose up to 3 more to compare them.",
    );
    expect(link("Make a report").getAttribute("href")).toBe(`${REPORTS}/new?of=e2`);
    for (const name of ["One", "Three", "Four"]) await user.click(box(name));
    expect(link("Compare in a report").getAttribute("href")).toBe(`${REPORTS}/new?of=e2,e1,e3,e4`);
    // Four fit beside each other.
    expect(box("Five")).toHaveProperty("disabled", true);
    await user.click(box("One"));
    expect(box("Five")).toHaveProperty("disabled", false);
    expect(link("Compare in a report").getAttribute("href")).toBe(`${REPORTS}/new?of=e2,e3,e4`);
    await user.click(button("Clear"));
    expect(screen.queryByRole("link", { name: "Compare in a report" })).toBeNull();
    // Whoever chooses one stays where they are.
    expect(where()).toBe("/reviews/evaluations");
  });

  it("can be chosen for a report on the chats", async () => {
    const { user } = visit("/chats/evaluations", {
      "/chat-evaluations": going(
        [],
        chatRow({ createdAt: ago(HOUR) }),
        chatRow({ id: "r2", name: "Later" }),
        judgesRow({ name: "Can it grade?" }),
      ),
    });
    await user.click(await screen.findByRole("checkbox", { name: "Choose Later" }));
    await user.click(screen.getByRole("checkbox", { name: "Choose Before the change" }));
    expect(screen.queryByRole("checkbox", { name: /Can it grade/ })).toBeNull();
    expect(link("Compare in a report").getAttribute("href")).toBe(`${CHAT_REPORTS}/new?of=r2,r1`);
  });
});
