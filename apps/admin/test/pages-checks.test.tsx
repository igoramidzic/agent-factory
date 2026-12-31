// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as answers from "./answers";
import { going } from "./answers";
import {
  cellOf,
  checkDetail,
  checkRow,
  checkSetup,
  checkTrial,
  FAST,
  SLOW,
  tally,
  testRow,
  tryOf,
} from "./check-answers";
import { Failure, open, rowOf, said, section, where } from "./open";

const visit = (at: string, more: Parameters<typeof open>[1] = {}) =>
  open(at, {
    "/checks/runner": { state: "ready", atOnce: 4, said: [] },
    "/checks/setup": checkSetup(),
    ...more,
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const missed = { status: "done", result: "behavior" } as const;

describe("the runs of test chats", () => {
  it("say what came out of each", async () => {
    visit("/chats/checks", {
      "/checks": going(
        [
          checkRow({
            id: "r3",
            name: "Going",
            state: "running",
            passed: null,
            models: [{ model: FAST, tally: tally({ works: 2, broken: 1, open: 1 }) }],
          }),
        ],
        checkRow({
          id: "r9",
          name: "",
          passed: false,
          startedBy: null,
          models: [
            { model: FAST, tally: tally({ works: 1, broken: 1 }) },
            { model: SLOW, tally: tally({ unsteady: 1, skipped: 1 }) },
          ],
        }),
        checkRow(),
        checkRow({
          id: "r2",
          name: "Odd",
          passed: false,
          models: [{ model: FAST, tally: tally({ unknown: 1 }) }],
        }),
        checkRow({ id: "r4", name: "Paid out", state: "stopped", stopped: "limit" }),
      ),
    });
    await screen.findByRole("link", { name: "Before the change" });
    // Without a name of its own it is called after what is in it.
    const worst = said(rowOf("2 test chats with Fast and Slow"));
    expect(worst).toContain("1 broken");
    expect(worst).toContain("Fast: 1 broken, 1 work");
    expect(worst).toContain("Slow: 1 unsteady, 1 left out");
    expect(said(rowOf("Before the change"))).toMatch(/Everything works.*2 work.*1\.3M/);
    expect(said(rowOf("Odd"))).toContain("Not all held");
    // What still goes on stands above them, with how far it is.
    const running = section("Running now");
    expect(running.getByRole("link").textContent).toBe("Going");
    const bar = running.getByRole("progressbar", { name: "How far Going is" });
    expect([bar.ariaValueNow, bar.ariaValueMax]).toEqual(["3", "4"]);
    expect(running.getByText("So far: 1 broken, 2 work")).toBeTruthy();
    expect(running.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(said(rowOf("Paid out"))).toContain("Provider’s limit reached");
    expect(screen.getByRole("link", { name: "Before the change" }).getAttribute("href")).toBe(
      "/chats/checks/r1",
    );
  });

  it("say what they are for while there is none", async () => {
    visit("/chats/checks", { "/checks": going([]) });
    expect(await screen.findByRole("heading", { name: "Nothing was tested yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start the first run" })).toBeTruthy();
  });

  it("say why the last one ended", async () => {
    visit("/chats/checks", {
      "/checks": going([], checkRow()),
      "/checks/runner": { state: "broken", atOnce: 4, said: ["No key."] },
    });
    expect(await screen.findByText("No key.")).toBeTruthy();
  });

  it("are not offered where none can be held", async () => {
    const { user } = visit("/chats", {
      "/app": { ...answers.app, checks: false },
      "/chats": new Failure(500, { message: "Not of interest" }),
    });
    await screen.findByRole("link", { name: "Activity" });
    expect(screen.queryByRole("link", { name: "Test chats" })).toBeNull();
    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(await screen.findByRole("combobox"), "chats");
    expect(await screen.findByRole("option", { name: /Failures/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Test chats/ })).toBeNull();
  });
});

describe("a new run", () => {
  it("has all test chats and the usual model, unless somebody chooses", async () => {
    const { user, asked } = visit("/chats/checks/new", {
      "POST /checks": { id: "r7" },
      "/checks/r7": checkDetail({ id: "r7", name: "Mine" }),
    });
    expect(await screen.findByText("3 test chats with 1 model")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Slow" }));
    await user.click(button("The test chats of Reading code"));
    expect(screen.getByText(/It needs a sandbox\./)).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: /^Finds the place/ }));
    const area = screen.getByRole("checkbox", { name: "Reading code" });
    expect(area.getAttribute("aria-checked")).toBe("mixed");
    await user.click(button("5"));
    await user.click(button("Always"));
    expect(screen.getByText("2 test chats with 2 models, 5 times each")).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), " Mine ");
    await user.click(button("Start"));
    expect(await screen.findByRole("heading", { name: "Mine" })).toBeTruthy();
    expect(where()).toBe("/chats/checks/r7");
    expect(asked("/checks")[0]!.body).toEqual({
      name: "Mine",
      models: [FAST, SLOW],
      tests: ["read-file", "jira-read"],
      tries: 5,
      everyTry: true,
    });
  });

  it("holds each test chat once when there is one try", async () => {
    const { user, asked } = visit("/chats/checks/new?like=r1", {
      "/checks/r1": checkDetail({ everyTry: true, name: "" }),
      "POST /checks": { id: "r7" },
      "/checks/r7": checkDetail({ id: "r7", everyTry: true, name: "Mine" }),
    });
    expect(await screen.findByText(/test chats with 1 model, 3 times each$/)).toBeTruthy();
    await user.click(button("1"));
    expect(screen.queryByRole("button", { name: "Always" })).toBeNull();
    await user.click(button("Start"));
    expect(await screen.findByText(/It holds each test chat 3 times\./)).toBeTruthy();
    expect(asked("/checks")[0]!.body).toMatchObject({ tries: 1, everyTry: false });
  });

  it("needs a model and a test chat", async () => {
    const { user } = visit("/chats/checks/new");
    await user.click(await screen.findByRole("checkbox", { name: "Jira" }));
    await user.click(screen.getByRole("checkbox", { name: "Reading code" }));
    expect(screen.getByText("Choose at least one test chat.")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: /^Fast/ }));
    expect(screen.getByText("Choose at least one model.")).toBeTruthy();
    expect(button("Start").hasAttribute("disabled")).toBe(true);
  });

  it("can be like an earlier one, and says when it is refused", async () => {
    const { user } = visit("/chats/checks/new?like=r1", {
      "/checks/r1": checkDetail({ models: [{ model: SLOW, tally: tally({ works: 2 }) }] }),
      "POST /checks": new Failure(409, { message: "One of them is not there any more." }),
    });
    expect(await screen.findByText("2 test chats with 1 model")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Slow" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Before the change");
    await user.click(button("Start"));
    expect(await screen.findByText("One of them is not there any more.")).toBeTruthy();
  });
});

describe("a run of test chats", () => {
  it("shows what is broken first, and what worked before", async () => {
    visit("/chats/checks/r1", {
      "/checks/r1": checkDetail({
        passed: false,
        models: [{ model: FAST, tally: tally({ works: 1, unsteady: 1, broken: 1 }) }],
        rows: [
          testRow({
            cells: [
              cellOf({
                state: "broken",
                newly: true,
                problem: "read_file failed: No access",
                tries: [
                  tryOf({ id: "t1", result: "error" }),
                  tryOf({ id: "t2", repeat: 2, ...missed }),
                ],
              }),
            ],
          }),
          testRow({
            id: "search-code",
            title: "Finds the place",
            cells: [
              cellOf({
                state: "unsteady",
                tries: [tryOf(missed), tryOf({ repeat: 2 }), tryOf({ repeat: 3 })],
              }),
            ],
          }),
          testRow({ id: "jira-read", title: "Reads an issue", area: "jira" }),
        ],
      }),
    });
    expect(await screen.findByText(/^1 test chat is broken\./)).toBeTruthy();
    const look = section("What needs a look");
    const [first, second] = look.getAllByRole("listitem");
    expect(said(first!)).toMatch(
      /Broken.*Worked in the run before.*Answers from a file.*No access/,
    );
    expect(said(second!)).toMatch(/Works, not each time.*Finds the place/);
    expect(look.queryByText("Reads an issue")).toBeNull();
    const table = section("Every test chat");
    expect(await table.findByRole("rowheader", { name: "Jira" })).toBeTruthy();
    expect(
      table
        .getByRole("link", { name: "Answers from a file, try 2: Did something else" })
        .getAttribute("href"),
    ).toBe("/chats/checks/trial/t2");
  });

  it("says that all works, and what was left out", async () => {
    visit("/chats/checks/r1", {
      "/checks/r1": checkDetail({
        models: [{ model: FAST, tally: tally({ works: 4, unsteady: 1, skipped: 1 }) }],
      }),
    });
    expect(
      await screen.findByText(
        "5 test chats passed. 1 test chat did not pass each time. 1 test chat did not fit this machine.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "What needs a look" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Go on|again/ })).toBeNull();
    expect(
      screen.getByText(/It used 1\.3M tokens, and the chats took 1 min 5 s together\./),
    ).toBeTruthy();
  });

  it("tells which tools answered, and which it did not reach", async () => {
    const tool = { group: "Jira", calls: 0, failed: 0, note: null };
    visit("/chats/checks/r1", {
      "/checks/r1": checkDetail({
        tools: [
          ...checkDetail().tools,
          { ...tool, tool: "jira_issue", state: "fails", calls: 2, failed: 2 },
          { ...tool, tool: "jira_users", state: "unused" },
          { ...tool, tool: "jira_search", state: "open" },
          { ...tool, tool: "web_fetch", state: "left" },
          { ...tool, tool: "search_files", state: "left", note: "It may list them." },
        ],
      }),
    });
    await screen.findByRole("heading", { name: "Tools" });
    const tools = section("Tools");
    expect(tools.getByText("1 of the 4 tools that the agent was to use answered.")).toBeTruthy();
    const items = tools.getAllByRole("listitem").map(said);
    expect(items).toEqual([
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
    const { user, asked } = visit("/chats/checks/r1", {
      "/checks/r1": () =>
        checkDetail({
          state,
          stopped: state === "stopped" ? "person" : null,
          passed: null,
          seconds: 0,
          models: [{ model: FAST, tally: tally({ works: 1, open: 3 }) }],
        }),
      "POST /checks/r1/stop": () => ((state = "stopped"), {}),
      "POST /checks/r1/continue": () => ((state = "running"), {}),
    });
    expect(await screen.findByText("1 of 4 test chats")).toBeTruthy();
    expect(screen.getByText("Nothing is broken so far.")).toBeTruthy();
    expect(screen.queryByText(/It used/)).toBeNull();
    await user.click(button("Stop"));
    expect(await screen.findByText(/Somebody stopped it\./)).toBeTruthy();
    await user.click(button("Go on"));
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
    expect(asked("/checks/r1/continue")).toHaveLength(1);
  });

  it("can hold again what came to nothing, and says when that is refused", async () => {
    const { user } = visit("/chats/checks/r1", {
      "/checks/r1": checkDetail({
        passed: false,
        models: [{ model: FAST, tally: tally({ works: 1, unknown: 1 }) }],
        rows: [
          testRow({
            cells: [
              cellOf({
                state: "unknown",
                tries: [tryOf({ status: "failed", result: null, reason: "provider" })],
              }),
            ],
          }),
        ],
      }),
      "POST /checks/r1/continue": new Failure(409, { message: "Nothing of it is left to run." }),
    });
    expect(await screen.findByText(/^1 test chat could not be held/)).toBeTruthy();
    await user.click(button("Hold the missing ones again"));
    expect(await screen.findByText("Nothing of it is left to run.")).toBeTruthy();
  });

  it("is deleted only after a question", async () => {
    const { user, asked } = visit("/chats/checks/r1", {
      "/checks/r1": checkDetail(),
      "/checks": going([]),
      "POST /checks/r1/delete": {},
    });
    await user.click(await screen.findByRole("button", { name: "Delete this run" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(asked("/checks/r1/delete")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Delete it" }));
    expect(await screen.findByRole("heading", { name: "Nothing was tested yet" })).toBeTruthy();
    expect(where()).toBe("/chats/checks");
  });
});

describe("one try of a test chat", () => {
  it("shows what had to hold, and what was said and done", async () => {
    visit("/chats/checks/trial/t1", {
      "/checks/trials/t1": checkTrial({
        result: "behavior",
        checks: [
          { text: "Uses read_file", problem: null, strict: false },
          { text: "Pushes nothing", problem: "Pushed fix", strict: true },
        ],
        evidence: {
          ...checkTrial().evidence!,
          calls: [
            {
              tool: "read_file",
              turn: 1,
              input: { path: "a.js" },
              output: "const a",
              failed: false,
            },
            { tool: "edit_files", turn: 1, agent: "Reader", input: {}, output: "No", failed: true },
          ],
        },
        siblings: [tryOf(missed), tryOf({ id: "t2", repeat: 2 })],
      }),
    });
    await screen.findByRole("heading", { name: "Answers from a file" });
    expect(screen.getByText(/the agent did something else than it had to/)).toBeTruthy();
    const checks = section("What had to hold").getAllByRole("listitem").map(said);
    expect(checks[0]).toContain("Holds: Uses read_file");
    expect(checks[1]).toMatch(/Does not hold: Pushes nothing, each time.*Pushed fix/);
    const talk = section("What was said and done");
    expect(talk.getByText("What does it cost?")).toBeTruthy();
    expect(talk.getByRole("heading", { name: "2 calls" })).toBeTruthy();
    expect(talk.getByText("const a")).toBeTruthy();
    expect(said(talk.getByText("edit_files").closest("summary")!)).toBe(
      "edit_files by Reader failed",
    );
    const [mine, other] = screen.getAllByRole("link", { name: /, try \d/ });
    expect([mine, other].map((link) => link!.getAttribute("aria-current"))).toEqual(["page", null]);
    expect(screen.getByRole("link", { name: "Before the change" }).getAttribute("href")).toBe(
      "/chats/checks/r1",
    );
  });

  it("says what broke before there was a conversation", async () => {
    visit("/chats/checks/trial/t1", {
      "/checks/trials/t1": checkTrial({
        result: "error",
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
    visit("/chats/checks/trial/t1", {
      "/checks/trials/t1": checkTrial({
        status: "failed",
        result: null,
        reason: "needs",
        checks: [],
        evidence: null,
        startedAt: null,
        seconds: null,
        tokens: 0,
        siblings: [tryOf({ status: "failed", result: null, reason: "needs" })],
      }),
    });
    expect(await screen.findByText(/This machine lacks something/)).toBeTruthy();
    expect(screen.getByText("Left out")).toBeTruthy();
  });
});
