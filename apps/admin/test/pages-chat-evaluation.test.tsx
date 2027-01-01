// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { going } from "./answers";
import {
  judgesRow,
  evaluationDetail,
  judged,
  longRow,
  SLOW_NAME,
  tally,
  testRow,
  tool,
  tryOf,
  use,
} from "./chat-answers";
import { Failure, said, section, where } from "./open";
import { visit, button } from "./chat-pages";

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

  it("says who took part, and leads to a report on it", async () => {
    visit("/chats/evaluations/r1", { "/chat-evaluations/r1": evaluationDetail() });
    expect(
      await screen.findByText(new RegExp(`${SLOW_NAME} plays the person and grades\\.`)),
    ).toBeTruthy();
    await screen.findByRole("link", { name: "Long chats" });
    expect(said(cardOf("Long chats"))).toBe("Long chats1 of 2 done right, 1 not right");
    expect(
      screen.getAllByRole("link", { name: "Report" }).map((link) => link.getAttribute("href")),
    ).toContain("/chats/evaluations/reports/new?of=r1");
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
    expect(screen.queryByRole("link", { name: "Report" })).toBeNull();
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
