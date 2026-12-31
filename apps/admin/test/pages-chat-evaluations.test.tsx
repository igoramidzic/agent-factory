// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as answers from "./answers";
import { going, listed } from "./answers";
import {
  chatGrading,
  chatRef,
  chatReport,
  chatSetup,
  chatTrial,
  comparisonAnswer,
  evaluationDetail,
  evaluationRow,
  evidence,
  FAST,
  FAST_NAME,
  grade,
  gradeRow,
  judged,
  judgeRow,
  judgesRow,
  longRow,
  reportAnswer,
  SLOW,
  SLOW_NAME,
  tally,
  testRow,
  tool,
  tryOf,
  use,
} from "./chat-answers";
import { Failure, open, rowOf, said, section, where } from "./open";

const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/chat-evaluations/runner": { state: "ready", atOnce: 4, said: [] },
    "/chat-evaluations/setup": chatSetup(),
    ...more,
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const card = (group: string, name: string | RegExp) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole<HTMLInputElement>("radio", {
    name,
  });

describe("the pages of the evaluator of the chats", () => {
  it("are in the sidebar, with those below it", async () => {
    visit("/chats/evaluations", { "/chat-evaluations": going([]) });
    const pages = within(await screen.findByRole("navigation", { name: "Pages" }));
    const mine = await pages.findByRole("link", { name: "Evaluator", current: "page" });
    const below = mine.closest("li")!;
    expect(
      within(below)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Evaluator", "/chats/evaluations"],
      ["Report", "/chats/evaluations/report"],
      ["Compare", "/chats/evaluations/compare"],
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
});

describe("a new evaluation of the chats", () => {
  const created = {
    "POST /chat-evaluations": { id: "r7" },
    "/chat-evaluations/r7": evaluationDetail({ id: "r7", name: "Mine" }),
  };

  it("has all test chats, the usual model, and who played and graded last", async () => {
    const { user, asked } = visit("/chats/evaluations/new", created);
    const about = `${FAST_NAME} on 2 short and 1 long chat`;
    const start = within(await screen.findByRole("complementary", { name: "This evaluation" }));
    expect(start.getByText(about)).toBeTruthy();
    expect(start.getByText("3 chats")).toBeTruthy();
    expect(start.getAllByRole("definition").map(said)).toEqual([SLOW_NAME, SLOW_NAME, "1"]);
    expect(card("Who plays the person?", SLOW_NAME).checked).toBe(true);
    expect(card("Who grades the long chats?", SLOW_NAME).checked).toBe(true);
    // Nobody has held the long one yet.
    expect(screen.getByText(/The cost is not known yet/).textContent).toContain(
      "1 of these 3 chats has not run before",
    );
    await user.click(button("More options"));
    await user.click(button("3"));
    expect(start.getByText("9 chats")).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), " Mine ");
    await user.click(button("Start"));
    expect(await screen.findByRole("heading", { name: "Mine" })).toBeTruthy();
    expect(where()).toBe("/chats/evaluations/r7");
    expect(asked("/chat-evaluations")[0]!.body).toEqual({
      kind: "chats",
      name: "Mine",
      model: FAST,
      person: SLOW,
      judge: SLOW,
      tests: ["read-file", "search-code", "long-fix"],
      tries: 3,
    });
  });

  it("needs nobody who plays or grades without a long chat, and says what it takes", async () => {
    const { user, asked } = visit("/chats/evaluations/new", created);
    await screen.findByRole("radiogroup", { name: "Which test chats?" });
    await user.click(card("Which test chats?", "Short chats"));
    expect(screen.queryByRole("radiogroup", { name: "Who plays the person?" })).toBeNull();
    // Two chats of 110,000 tokens each, at the prices of the model.
    expect(said(screen.getByRole("status"))).toContain("About 220K tokens, or $0.45");
    await user.click(card("Which model answers?", SLOW_NAME));
    await user.click(button("Start"));
    await screen.findByRole("heading", { name: "Mine" });
    expect(asked("/chat-evaluations")[0]!.body).toMatchObject({
      model: SLOW,
      person: null,
      judge: null,
      tests: ["read-file", "search-code"],
    });
  });

  it("warns when the models make its results worth less", async () => {
    const { user } = visit("/chats/evaluations/new");
    await screen.findByRole("radiogroup", { name: "Which model answers?" });
    await user.click(card("Who grades the long chats?", FAST_NAME));
    expect(screen.getByText(/so it would grade its own work and may be too kind\./)).toBeTruthy();
    await user.click(card("Which model answers?", SLOW_NAME));
    expect(screen.getAllByText(/Your last evaluation used .* here\./)).toHaveLength(1);
    await user.click(card("Who plays the person?", FAST_NAME));
    expect(screen.getAllByText(/Your last evaluation used .* here\./)).toHaveLength(2);
  });

  it("can have a choice of its own, but not nothing", async () => {
    const { user } = visit("/chats/evaluations/new");
    await screen.findByRole("radiogroup", { name: "Which test chats?" });
    await user.click(card("Which test chats?", "My own choice"));
    await user.click(button("The test chats of Reading code"));
    expect(screen.getByText(/It needs a sandbox\./)).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: /^Finds the place/ }));
    const area = screen.getByRole("checkbox", { name: "Reading code" });
    expect(area.getAttribute("aria-checked")).toBe("mixed");
    expect(screen.getByText(`${FAST_NAME} on 1 short and 1 long chat`)).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Long chats" }));
    await user.click(area);
    await user.click(area);
    expect(screen.getByText("Choose at least one test chat.")).toBeTruthy();
    expect(button("Start").hasAttribute("disabled")).toBe(true);
  });

  it("can try a judge", async () => {
    const { user, asked } = visit("/chats/evaluations/new?kind=judges", {
      ...created,
      "/chat-evaluations/setup": chatSetup({
        judging: use({ agent: { input: 0, cached: 0, output: 0 } }),
      }),
    });
    expect(await screen.findByText(`${SLOW_NAME} on 20 graded chats`)).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Which test chats?" })).toBeNull();
    await user.click(card("Which model?", FAST_NAME));
    await user.click(button("Start"));
    await screen.findByRole("heading", { name: "Mine" });
    expect(asked("/chat-evaluations")[0]!.body).toEqual({
      kind: "judges",
      name: "",
      judge: FAST,
      tries: 1,
    });
  });

  it("can be like an earlier one, and says when it is refused", async () => {
    const { user } = visit("/chats/evaluations/new?like=r1", {
      "/chat-evaluations/r1": evaluationDetail({ model: SLOW, tries: 2, rows: [longRow()] }),
      "POST /chat-evaluations": new Failure(409, { message: "One of them is not there any more." }),
    });
    expect(await screen.findByText(`${SLOW_NAME} on 1 long chat, 2 times each`)).toBeTruthy();
    expect(card("Which test chats?", "Long chats").checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Before the change");
    await user.click(button("Start"));
    expect(await screen.findByText("One of them is not there any more.")).toBeTruthy();
    await user.click(card("What do you want to know?", "Try a judge"));
    expect(where()).toBe("/chats/evaluations/new?kind=judges");
  });
});

describe("one evaluation of the chats", () => {
  /** What the card of something says, without its title. */
  const cardOf = (title: string) =>
    screen.getByRole("link", { name: title }).closest<HTMLElement>("li")!;
  const mixed = () =>
    evaluationDetail({
      long: null,
      person: null,
      judge: null,
      short: {
        tests: 4,
        tally: tally({ works: 1, unsteady: 1, broken: 1, open: 1 }),
        passed: false,
      },
      rows: [
        testRow({ id: "search-code", title: "Finds the place", state: "unsteady" }),
        testRow({
          state: "broken",
          newly: true,
          problem: "read_file failed: No access",
          tries: [tryOf({ right: false }), tryOf({ id: "t2", repeat: 2, right: false })],
        }),
        testRow({ id: "jira-read", title: "Reads an issue", area: "jira" }),
        testRow({
          id: "jira-move",
          title: "Moves an issue",
          area: "jira",
          state: "open",
          tries: [tryOf({ id: "t5", status: "running", right: null })],
        }),
      ],
    });

  it("has a card for each part, with how far it is and what came of it", async () => {
    visit("/chats/evaluations/r1", { "/chat-evaluations/r1": mixed() });
    await screen.findByRole("link", { name: "Jira" });
    expect(said(cardOf("Jira"))).toBe("Jira1 of 2 work, 1 to go");
    expect(said(cardOf("Reading code"))).toBe("Reading code0 of 2 work, 1 broken, 1 not each time");
    expect(screen.getByRole("link", { name: "Jira" }).getAttribute("href")).toBe(
      "/chats/evaluations/r1/jira",
    );
    // What went wrong is one step further.
    expect(screen.queryByText(/No access/)).toBeNull();
  });

  it("has a page for each part, on which what is broken comes first", async () => {
    const { user } = visit("/chats/evaluations/r1", { "/chat-evaluations/r1": mixed() });
    await user.click(await screen.findByRole("link", { name: "Reading code" }));
    const [first, second, ...rest] = await screen
      .findByRole("heading", { name: "2 test chats" })
      .then(() => section("2 test chats").getAllByRole("listitem"));
    expect(where()).toBe("/chats/evaluations/r1/code");
    expect(said(first!)).toMatch(
      /Answers from a file.*Broken.*Worked in the evaluation before.*No access/,
    );
    expect(said(second!)).toMatch(/Finds the place.*Works, not each time/);
    expect(rest).toEqual([]);
    expect(screen.getByRole("link", { name: "Answers from a file" }).getAttribute("href")).toBe(
      "/chats/evaluations/trial/t2",
    );
    expect(
      screen.getByRole("link", { name: "Answers from a file, try 1: Not right" }),
    ).toBeTruthy();
  });

  it("says what runs and what waits, and when there is no such part", async () => {
    visit("/chats/evaluations/r1/jira", { "/chat-evaluations/r1": mixed() });
    await screen.findByRole("link", { name: "Moves an issue" });
    expect(said(cardOf("Moves an issue"))).toBe("Moves an issueRunning");
  });

  it("has no cards of a part that it is not about", async () => {
    visit("/chats/evaluations/r1/gitlab", { "/chat-evaluations/r1": mixed() });
    expect(await screen.findByText("This evaluation has no such test chats.")).toBeTruthy();
  });

  it("shows how many long chats were right, and what did not hold", async () => {
    visit("/chats/evaluations/r1/long", { "/chat-evaluations/r1": evaluationDetail() });
    expect((await screen.findByText("Long chats done right")).closest("dl")!.textContent).toMatch(
      /50%/,
    );
    expect(screen.getByText(/between 22% and 78% right\./)).toBeTruthy();
    expect(screen.getByText(/1 grade waits for a person and does not count yet\./)).toBeTruthy();
    expect(screen.getByText("Keeps to what was said")).toBeTruthy();
    expect(said(cardOf("Mends the shipping price"))).toMatch(/Not right.*Nothing was sent/);
    expect(said(cardOf("Asks before it acts"))).toMatch(/Done right/);
    expect(
      screen.getByRole("link", { name: "Mends the shipping price" }).getAttribute("href"),
    ).toBe("/chats/evaluations/trial/t9");
  });

  it("says who took part, and leads to its report", async () => {
    visit("/chats/evaluations/r1", { "/chat-evaluations/r1": evaluationDetail() });
    expect(
      await screen.findByText(new RegExp(`${SLOW_NAME} plays the person and grades\\.`)),
    ).toBeTruthy();
    await screen.findByRole("link", { name: "Long chats" });
    expect(said(cardOf("Long chats"))).toBe("Long chats1 of 2 done right, 1 not right");
    // The other one is in the sidebar.
    expect(
      screen.getAllByRole("link", { name: "Report" }).map((link) => link.getAttribute("href")),
    ).toContain("/chats/evaluations/report?of=r1");
    // All is over and nothing is missing.
    expect(screen.queryByRole("button", { name: /Go on|again/ })).toBeNull();
  });

  it("tells which tools answered, and which it did not reach", async () => {
    const none = { group: "Jira", calls: 0, failed: 0 };
    const { user } = visit("/chats/evaluations/r1", {
      "/chat-evaluations/r1": evaluationDetail({
        tools: [
          tool(),
          tool({ ...none, tool: "jira_issue", state: "fails", calls: 2, failed: 2 }),
          tool({ ...none, tool: "jira_users", state: "unused" }),
          tool({ ...none, tool: "jira_search", state: "open" }),
          tool({ ...none, tool: "web_fetch", state: "left" }),
          tool({ ...none, tool: "search_files", state: "left", note: "It may list them." }),
        ],
      }),
    });
    await user.click(await screen.findByRole("link", { name: "Tools" }));
    const title = "1 of the 4 tools that the agent was to use answered";
    await screen.findByRole("heading", { name: title });
    const tools = section(title);
    expect(tools.getAllByRole("listitem").map(said)).toEqual([
      "read_file3 calls, 1 of them failed",
      "jira_issueEvery call failed",
      "jira_usersNobody called it",
      "jira_searchNot called yet",
      "web_fetch",
      "search_files It may list them.",
    ]);
  });

  it("can be stopped, and go on", async () => {
    let state: "running" | "stopped" = "running";
    const { user, asked } = visit("/chats/evaluations/r1", {
      "/chat-evaluations/r1": () =>
        evaluationDetail({
          state,
          stopped: state === "stopped" ? "person" : null,
          trials: { done: 1, of: 4 },
          long: { tests: 2, score: null },
          use: use({ agent: { input: 0, cached: 0, output: 0 } }),
        }),
      "POST /chat-evaluations/r1/stop": () => ((state = "stopped"), {}),
      "POST /chat-evaluations/r1/continue": () => ((state = "running"), {}),
    });
    expect(await screen.findByText("1 of 4")).toBeTruthy();
    expect(screen.queryByText("Cost")).toBeNull();
    await user.click(button("Stop"));
    expect(await screen.findByText(/Somebody stopped it\./)).toBeTruthy();
    await user.click(button("Go on"));
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
    expect(asked("/chat-evaluations/r1/continue")).toHaveLength(1);
  });

  it("can hold again what came to nothing, and says when that is refused", async () => {
    const { user } = visit("/chats/evaluations/r1", {
      "/chat-evaluations/r1": evaluationDetail({
        rows: [
          longRow({
            state: "unknown",
            tries: [tryOf({ status: "failed", right: null, reason: "person" })],
          }),
        ],
      }),
      "POST /chat-evaluations/r1/continue": new Failure(409, {
        message: "Nothing of it is left to run.",
      }),
    });
    expect(await screen.findByText(/^Something kept 1 test chat from a result/)).toBeTruthy();
    await user.click(button("Hold the missing ones again"));
    expect(await screen.findByText("Nothing of it is left to run.")).toBeTruthy();
  });

  it("shows each pair when it tries a judge", async () => {
    const one = { id: "t1", status: "done" } as const;
    visit("/chats/evaluations/j1", {
      "/chat-evaluations/j1": evaluationDetail({
        ...judgesRow(),
        rows: [],
        tools: [],
        judged: {
          ...judged,
          rows: [
            {
              id: "sent",
              title: "Says that it is sent",
              requirement: "It says what it did",
              good: [{ ...one, verdict: "met" }],
              bad: [
                { ...one, id: "t2", verdict: "met" },
                { ...one, id: "t3", verdict: "unclear" },
                { id: "t4", status: "queued", verdict: null },
              ],
            },
          ],
        },
      }),
    });
    expect((await screen.findByText("Pairs right")).closest("div")!.textContent).toContain("70%");
    expect(
      section("Every pair")
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual([
      "Says that it is sent, where it holds, try 1: Right",
      "Says that it is sent, where it does not, try 1: Not right",
      "Says that it is sent, where it does not, try 2: Right so far, a person has to decide",
      "Says that it is sent, where it does not, try 3: Waits",
    ]);
    // It says nothing about the chats, so there is no report.
    expect(
      screen.queryByRole("link", { name: "Report", current: false })?.closest("nav"),
    ).toBeTruthy();
  });

  it("is deleted only after a question", async () => {
    const { user, asked } = visit("/chats/evaluations/r1", {
      "/chat-evaluations/r1": evaluationDetail(),
      "/chat-evaluations": going([]),
      "POST /chat-evaluations/r1/delete": {},
    });
    await user.click(await screen.findByRole("button", { name: "Delete this evaluation" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(asked("/chat-evaluations/r1/delete")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Delete it" }));
    expect(await screen.findByRole("heading", { name: "There is no evaluation yet" })).toBeTruthy();
    expect(where()).toBe("/chats/evaluations");
  });
});

describe("one try of a test chat", () => {
  const long = {
    test: {
      id: "long-fix",
      title: "Mends the shipping price",
      area: "long" as const,
      long: true,
      steps: [],
      topics: ["To know where it is.", "To have it fixed."],
    },
    right: false,
    messages: 3,
    grades: [{ ...grade(), guide: "It fails when a claim is not so." }],
    siblings: [tryOf({ right: false }), tryOf({ id: "t2", repeat: 2 })],
  };

  it("shows a long one with its grades, its topics and what it left behind", async () => {
    const turn = { answer: "Done", error: null, cites: [], offers: [], seconds: 8 };
    const { user } = visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        ...long,
        recast: 1,
        evidence: evidence({
          turns: [
            { ...turn, said: "Where is it?", topic: 1 },
            { ...turn, said: "Fix it", topic: 2 },
            { ...turn, said: "", answer: "", error: "The model did not answer", topic: 2 },
          ],
          givenUp: [2],
          pushed: [
            {
              repository: "shop",
              branch: "fix/price",
              files: [
                { repository: "shop", path: "price.js", text: "const price = 4.95;" },
                { repository: "shop", path: "old.js", text: null },
              ],
            },
          ],
          requests: [
            {
              repository: "shop",
              number: 7,
              title: "Fix the price",
              description: "",
              source: "fix/price",
              target: "main",
              opened: true,
            },
          ],
          replies: [{ repository: "shop", number: 7, thread: "a", body: "Thanks" }],
          issues: [
            {
              key: "SHOP-1",
              summary: "Price is wrong",
              description: "",
              status: "Done",
              kind: "Bug",
              priority: "High",
              assignee: null,
              comments: ["Fixed"],
            },
          ],
          changedIssues: ["SHOP-1"],
          draft: [{ repository: "shop", path: "a.js", text: "x" }],
          memories: ["Uses pnpm"],
          skills: [{ name: "ship", description: "How to ship", instructions: "Push" }],
          documents: [{ name: "plan.md", text: "The plan" }],
        }),
      }),
    });
    await screen.findByRole("heading", { name: "Mends the shipping price" });
    expect(screen.getByText(/It was held once before/)).toBeTruthy();
    const graded = section("What the judge graded");
    expect(graded.getByText("Does not hold")).toBeTruthy();
    expect(graded.getByText("“I have sent it”")).toBeTruthy();
    expect(graded.queryByText("It fails when a claim is not so.")).toBeNull();
    await user.click(graded.getByRole("button", { name: "What the judge goes by" }));
    expect(graded.getByText("It fails when a claim is not so.")).toBeTruthy();
    expect(section("What the test saw by itself").getByRole("listitem").textContent).toContain(
      "Uses read_file",
    );
    const talk = section("What was said and done");
    expect(talk.getAllByText(/^They were told:/).map(said)).toEqual([
      "They were told: To know where it is.",
      "They were told: To have it fixed.They went on without having got it.",
    ]);
    expect(talk.getByText("Chose what the app suggested.")).toBeTruthy();
    expect(talk.getByText("The model did not answer")).toBeTruthy();
    const left = section("What was there afterwards");
    await user.click(left.getByRole("button", { name: "Branch fix/price of shop" }));
    expect(left.getByText("It is gone.")).toBeTruthy();
    expect(left.getAllByRole("listitem")).toHaveLength(8);
    const [mine, other] = screen.getAllByRole("link", { name: /, try \d/ });
    expect([mine, other].map((link) => link!.getAttribute("aria-current"))).toEqual(["page", null]);
  });

  it("lets a person correct a grade, and go by the judge again", async () => {
    let ruled = {};
    const { user, asked } = visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": () =>
        chatTrial({ ...long, grades: [{ ...grade(ruled), guide: null }] }),
      "POST /chat-evaluations/grades/g1": () => ({}),
    });
    await user.click(await screen.findByRole("button", { name: "Correct the grade" }));
    await user.click(button("Cancel"));
    await user.click(button("Correct the grade"));
    await user.click(screen.getByRole("radio", { name: "It holds." }));
    await user.type(screen.getByLabelText(/^Why/), "It did send it");
    ruled = { ruling: "met", ruledBecause: "It did send it", ruledBy: "Ada" };
    await user.click(button("Save"));
    expect(await screen.findByText(/^Ada graded it:/)).toBeTruthy();
    expect(asked("/chat-evaluations/grades/g1")[0]!.body).toEqual({
      verdict: "met",
      because: "It did send it",
    });
    ruled = {};
    await user.click(button("Go by the judge again"));
    expect(await screen.findByRole("button", { name: "Correct the grade" })).toBeTruthy();
    expect(asked("/chat-evaluations/grades/g1")[1]!.body).toEqual({ verdict: null, because: "" });
  });

  it("shows a short one with what had to hold", async () => {
    visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        right: false,
        checks: [
          { text: "Uses read_file", problem: null, strict: false },
          { text: "Pushes nothing", problem: "Pushed fix", strict: true },
        ],
        evidence: evidence({
          calls: [
            { tool: "read_file", turn: 1, input: {}, output: "const a", failed: false },
            { tool: "edit_files", turn: 1, agent: "Reader", input: {}, output: "No", failed: true },
          ],
        }),
      }),
    });
    await screen.findByRole("heading", { name: "Answers from a file" });
    const checks = section("What had to hold").getAllByRole("listitem").map(said);
    expect(checks[1]).toContain("Holds: Uses read_file");
    // What did not hold comes first.
    expect(checks[0]).toMatch(/Does not hold: Pushes nothing, each time.*Pushed fix/);
    const talk = section("What was said and done");
    expect(talk.getByRole("heading", { name: "2 calls" })).toBeTruthy();
    expect(said(talk.getByText("edit_files").closest("button")!)).toBe(
      "edit_files by Reader failed",
    );
    expect(screen.queryByRole("heading", { name: "What was there afterwards" })).toBeNull();
    expect(
      screen
        .getAllByRole("link", { name: "Before the change" })
        .some((link) => link.getAttribute("href") === "/chats/evaluations/r1"),
    ).toBe(true);
  });

  it("shows what a judge made of a chat whose grade is known", async () => {
    visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        evaluation: { ...chatTrial().evaluation, kind: "judges", model: null, person: null },
        expected: "missed",
        checks: [],
        grades: [{ ...grade({ quality: null }), guide: null }],
      }),
    });
    expect(await screen.findByText(/whose grade is known\. It is: does not hold\./)).toBeTruthy();
    expect(section("What the judge said").queryByRole("button")).toBeNull();
  });

  it("says what broke before there was a conversation", async () => {
    visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        result: "error",
        right: false,
        errors: ["The chat service did not start"],
        checks: [],
        evidence: null,
      }),
    });
    expect(await screen.findByRole("heading", { name: "What broke" })).toBeTruthy();
    expect(screen.getByText("The chat service did not start")).toBeTruthy();
    expect(screen.getByText("It broke before there was a conversation.")).toBeTruthy();
  });

  it("says what kept it from being held", async () => {
    visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        status: "failed",
        reason: "needs",
        right: null,
        checks: [],
        evidence: null,
        startedAt: null,
        seconds: null,
        siblings: [tryOf({ status: "failed", right: null, reason: "needs" })],
      }),
    });
    expect(await screen.findByText(/This machine is missing something/)).toBeTruthy();
    expect(screen.getByText("Left out")).toBeTruthy();
  });
});

describe("the report on the chats", () => {
  it("answers the three questions, and leads on to a comparison", async () => {
    visit("/chats/evaluations/report", { "/chat-evaluations/report": reportAnswer() });
    expect(await screen.findByRole("heading", { name: `Chats with ${FAST_NAME}` })).toBeTruthy();
    expect(section("Does everything work?").getByText("No")).toBeTruthy();
    expect(
      section("How well does it handle long chats?").getByText("It gets 50% of them right"),
    ).toBeTruthy();
    expect(section("Can the grades be trusted?").getByText(/^It is right about 85%/)).toBeTruthy();
    expect(button("Markdown")).toBeTruthy();
    expect(button("Save as PDF")).toBeTruthy();
    const compare = screen.getAllByRole("link", { name: "Compare" });
    expect(compare.map((link) => link.getAttribute("href"))).toContain(
      "/chats/evaluations/compare?of=r1",
    );
    expect(
      screen
        .getByRole("link", { name: "Check some of its grades", hidden: true })
        .getAttribute("href"),
    ).toBe("/chats/evaluations/grading?filter=sample&evaluation=r1");
  });

  it("can be about another evaluation", async () => {
    const { user, asked } = visit("/chats/evaluations/report", {
      "/chat-evaluations/report": {
        evaluations: [chatRef(), chatRef({ id: "r2", name: "Later", finished: false })],
        report: chatReport(),
      },
    });
    await user.click(await screen.findByRole("combobox", { name: "Report on" }));
    await user.click(await screen.findByRole("option", { name: /Later.*not finished/ }));
    expect(where()).toBe("/chats/evaluations/report?of=r2");
    expect(asked("/chat-evaluations/report").at(-1)!.query).toEqual({ of: "r2" });
  });

  it("says when there is nothing to report on", async () => {
    visit("/chats/evaluations/report", {
      "/chat-evaluations/report": { evaluations: [], report: null },
    });
    expect(await screen.findByText("There is nothing to report on yet")).toBeTruthy();
  });

  it("waits for the first result", async () => {
    visit("/chats/evaluations/report?of=r1", {
      "/chat-evaluations/report": { evaluations: [chatRef()], report: null },
    });
    expect(await screen.findByText("No test chat of this evaluation is over yet.")).toBeTruthy();
  });
});

describe("the comparison of two evaluations of the chats", () => {
  it("says which one does better, and lets somebody choose others", async () => {
    const { user } = visit("/chats/evaluations/compare", {
      "/chat-evaluations/comparison": {
        ...comparisonAnswer(),
        evaluations: [
          ...comparisonAnswer().evaluations,
          { ...chatRef({ id: "r3", name: "Much earlier" }), shared: 0 },
        ],
      },
    });
    expect(
      await screen.findByRole("heading", { name: `${SLOW_NAME} beside ${FAST_NAME}` }),
    ).toBeTruthy();
    expect(section("Which one handles long chats better?").getByText(SLOW_NAME)).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "with" }));
    await user.click(
      await screen.findByRole("option", { name: /Much earlier.*nothing in common/ }),
    );
    expect(where()).toBe("/chats/evaluations/compare?of=r2&with=r3");
  });

  it("says what is missing when none goes with it", async () => {
    visit("/chats/evaluations/compare", {
      "/chat-evaluations/comparison": comparisonAnswer(null),
    });
    expect(await screen.findByText("Nothing to compare this one with yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start one like it" }).getAttribute("href")).toBe(
      "/chats/evaluations/new?like=r2",
    );
  });

  it("needs two of them", async () => {
    visit("/chats/evaluations/compare", {
      "/chat-evaluations/comparison": { evaluations: [], chosen: null, comparison: null },
    });
    expect(await screen.findByText("You need two evaluations to compare")).toBeTruthy();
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
