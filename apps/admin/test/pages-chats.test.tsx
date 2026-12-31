// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  active,
  adoption,
  ago,
  app,
  failures,
  going,
  HOUR,
  MINUTE,
  overview,
  turn,
  usage,
} from "./answers";
import { evaluationRow, judgesRow } from "./chat-answers";
import { Failure, lastDay, open, section, where } from "./open";

describe("the page of the chats", () => {
  it("sums up the last day, and leads to what failed in it", async () => {
    const now = overview();
    Object.assign(now.chats.data!, { working: 3, waiting: 2, waitingSince: ago(MINUTE / 6) });
    Object.assign(now.chats.data!.day, { ended: 50, failed: 4, people: 7 });
    const { user } = open("/chats", {
      "/overview": now,
      "/chat-evaluations": going([], judgesRow(), evaluationRow()),
      "/chats/failures": failures(),
    });
    expect((await screen.findByText("8% of all")).closest("div")!.textContent).toMatch(/Failed.*4/);
    expect(screen.getByText("2 more wait for a place")).toBeTruthy();
    expect(await screen.findByRole("group", { name: "Answers in the last 4 weeks" })).toBeTruthy();
    // One that tried a judge says nothing about the chats.
    const newest = within((await screen.findByText("Newest evaluation")).closest("dl")!);
    expect(newest.getByText("Everything works")).toBeTruthy();
    expect(newest.getByText("50%")).toBeTruthy();
    expect(newest.getByRole("link", { name: "Before the change" }).getAttribute("href")).toBe(
      "/chats/evaluations/r1",
    );
    await user.click(screen.getByRole("link", { name: "Failed in 24 hours" }));
    expect(where()).toBe("/chats/failures");
  });

  it("says nothing of evaluations where there can be none", async () => {
    const { asked } = open("/chats", { "/app": { ...app, evaluator: false } });
    expect(await screen.findByRole("group", { name: "Answers in the last 4 weeks" })).toBeTruthy();
    expect(asked("/chat-evaluations")).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Evaluator" })).toBeNull();
  });
});

describe("the activity of the chats", () => {
  const answers = {
    "/chats/active": [],
    "/chats/turns": { rows: [], next: null },
  };

  it("shows who waits for what right now", async () => {
    open("/chats/activity", {
      ...answers,
      "/chats/active": [
        active({ id: "a", person: "Kim", state: "lost", restarts: 2 }),
        active({ id: "b", doing: "command", subagent: true, model: "openai:gpt-6" }),
      ],
    });
    const lost = (await screen.findByText("Kim")).closest("tr")!.textContent;
    expect(lost).toContain("Lost its process");
    expect(lost).toContain("begun 2 times, because its process went away");
    const command = screen.getByText("Sam").closest("tr")!.textContent;
    expect(command).toMatch(/Working.*Sam a subagent.*Running a command.*GPT-6.*1\smin/);
  });

  it("says that nothing goes on", async () => {
    open("/chats/activity", answers);
    expect(await screen.findByText("No chat is at work.")).toBeTruthy();
    expect(await screen.findByText("No chat has had an answer yet.")).toBeTruthy();
  });

  it("lists the latest answers, older ones on request", async () => {
    const { user, asked } = open("/chats/activity?person=p1", {
      ...answers,
      "/chats/turns": ({ query }) =>
        query.before
          ? { rows: [turn("7", { outcome: "stopped", tokens: null })], next: null }
          : { rows: [turn("9"), turn("8", { outcome: "failed", failure: "timeout" })], next: "8" },
    });
    expect(await screen.findByRole("heading", { name: "Latest answers for Sam" })).toBeTruthy();
    const list = section("Latest answers for Sam");
    const rows = () => list.getAllByRole("row").slice(1);
    expect(rows()[0]!.textContent).toMatch(/1 min ago.*Answered.*42\ss.*120K800$/);
    expect(rows()[1]!.textContent).toContain("The answer took too longChat c1");
    await user.click(screen.getByRole("button", { name: "Show older ones" }));
    await waitFor(() => expect(rows().length).toBe(3));
    expect(asked("/chats/turns").at(-1)!.query).toEqual({ person: "p1", before: "8" });
    expect(screen.queryByRole("button", { name: "Show older ones" })).toBeNull();
    await user.click(list.getByRole("button", { name: "Failed" }));
    await waitFor(() => expect(asked("/chats/turns").at(-1)!.query.outcome).toBe("failed"));
    await user.click(screen.getByRole("button", { name: "Show everybody" }));
    expect(where()).toBe("/chats/activity?outcome=failed");
  });
});

describe("the failures of the chats", () => {
  it("say how many there were, why, and how long people waited", async () => {
    const { user, asked } = open("/chats/failures", {
      "/chats/failures": failures({
        reasons: [
          {
            kind: "model_request_failed",
            count: 3,
            periods: [1, 2],
            people: 2,
            lastAt: ago(2.5 * HOUR),
          },
        ],
        models: [
          {
            model: "openai:gpt-6",
            answered: 6,
            failed: 2,
            stopped: 0,
            total: { half: 2 * MINUTE, most: null },
          },
          {
            model: null,
            answered: 90,
            failed: 2,
            stopped: 3,
            total: { half: null, most: null },
          },
        ],
        commands: {
          count: 900,
          wait: { half: 900, most: 12_000 },
          failures: [
            { failure: "setup", count: 5, periods: [5, 0] },
            { failure: "new" as "setup", count: 1, periods: [0, 1] },
          ],
        },
        pushes: { published: 8, blocked: 1, uncertain: 1 },
      }),
    });
    const failed = (await screen.findByText(/^4 of 100 answers/)).parentElement!;
    // 40% before, so that this is more than chance.
    expect(failed.textContent).toBe("Failed4%4 of 100 answersDown from 40%");
    expect(within(failed).getByRole("link").getAttribute("href")).toBe(
      "/chats/activity?outcome=failed",
    );
    const cause = screen.getByText("The request to the model failed").closest("li")!;
    expect(cause.textContent).toMatch(/^3.*Look at the quota.*2 people, last 2 h ago/);
    expect(screen.getByText("Dependencies could not be installed")).toBeTruthy();
    // A reason that this version does not know is better than none.
    expect(screen.getByText("new")).toBeTruthy();
    expect(screen.getByText(/^900 commands in all/).textContent).toMatch(/within 900\sms, and/);
    expect(screen.getByText("Refused").closest("li")!.textContent).toMatch(/1$/);
    expect(screen.getByText("GPT-6").closest("li")!.textContent).toMatch(
      /8 answers, half within 2\smin25%$/,
    );
    expect(await lastDay(user, "Answers that failed")).toBe(
      "Mon, 2 Mar 2026: 4 Failed, 96 Answered, 4% Share that failed",
    );
    expect(await lastDay(user, "Until the first words")).toMatch(
      /2\.1 s Half within, 9 s 19 of 20 within$/,
    );
    await user.click(screen.getByRole("button", { name: "26 weeks" }));
    await waitFor(() =>
      expect(asked("/chats/failures").at(-1)!.query).toMatchObject({ last: "26", unit: "week" }),
    );
    expect(where()).toBe("/chats/failures?time=26w");
  });

  it("say that nothing failed, or that nothing happened", async () => {
    const { totals } = failures();
    const { user } = open("/chats/failures", {
      "/chats/failures": ({ query }) =>
        failures(
          query.last === "7"
            ? { totals: { ...totals, answered: 0, failed: 0, stopped: 0 } }
            : { totals: { ...totals, failed: 0 } },
        ),
    });
    expect(await screen.findByText("No answer failed in this time.")).toBeTruthy();
    expect(screen.getByText("No chat ran a command in this time.")).toBeTruthy();
    expect(screen.queryByText("Changes that chats pushed")).toBeNull();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    expect(await screen.findByText("No answer ended in this time.")).toBeTruthy();
  });
});

describe("the usage of the chats", () => {
  const answers = { "/chats/adoption": adoption() };

  it("counts people, turns and tokens, day by day and for each", async () => {
    const { user, asked } = open("/chats/usage", {
      ...answers,
      "/chats/usage": usage({ side: { answers: 1, tokens: 700 } }),
      "/chats/active": [],
      "/chats/turns": { rows: [], next: null },
    });
    const people = await screen.findByText(/^of 9 with an account, 1 new/);
    expect(people.textContent).toContain("Down 50% from 4");
    expect(screen.getByText(/^3 started in this time/).textContent).toContain("As much as before");
    expect(screen.getByText(/^10 for each person/).textContent).toContain("Up 25% from 16");
    expect(screen.getByText(/^80% of the reading from the cache/)).toBeTruthy();
    expect(screen.getByText(/^3 of 4 ratings/)).toBeTruthy();
    expect(screen.getByText(/people asked 1 question on the side/)).toBeTruthy();
    expect(await lastDay(user, "Turns")).toBe("Mon, 2 Mar 2026: 17 Answered, 2 Stopped, 1 Failed");
    expect(await lastDay(user, "People")).toBe("Mon, 2 Mar 2026: 1 Back again, 1 New, 5 Chats");
    expect(screen.getByText("Default")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() =>
      expect(asked("/chats/usage").at(-1)!.query).toMatchObject({ last: "7", unit: "day" }),
    );
    // From a person to what went on with their chats.
    await user.click(await screen.findByRole("link", { name: "Sam" }));
    expect(where()).toBe("/chats/activity?person=p1");
  });

  it("shows what people do with them, when, and whether they come back", async () => {
    open("/chats/usage", {
      ...answers,
      "/chats/usage": usage({ reasons: [{ reason: "speed", count: 2 }] }),
    });
    const changed = (await screen.findByText("Changed code")).closest("li")!;
    expect(changed.textContent).toMatch(/240%$/);
    const page = within(screen.getByRole("main"));
    expect(page.getByText("Codebase index").closest("li")!.textContent).toMatch(/100%3 chats$/);
    expect(screen.getByText("Nobody used: Skills, Shared chats.")).toBeTruthy();
    expect(screen.getByText(/^Most on Monday, 09:00 to 10:00/)).toBeTruthy();
    expect(screen.getByText("Slow or inefficient").closest("li")!.textContent).toMatch(/2$/);
    // Three of the four came back in the week after, and one in the week after that.
    expect(screen.getByRole("row", { name: /16 Feb/ }).textContent).toMatch(/16 Feb475%25%$/);
    // Nobody started in this week, so nobody could come back.
    expect(screen.queryByRole("row", { name: /23 Feb/ })).toBeNull();
  });

  it("tells the hours apart by key, and as a table", async () => {
    const { user } = open("/chats/usage", answers);
    const map = await screen.findByRole("group", { name: "When people use them" });
    const says = () => within(map).getByRole("status").textContent;
    map.focus();
    // It begins at the busiest hour, and stops at the edge of the week.
    await user.keyboard("{ArrowRight}");
    expect(says()).toBe("Monday, 09:00 to 10:00: 15 turns");
    await user.keyboard("{ArrowUp}");
    expect(says()).toBe("Monday, 09:00 to 10:00: 15 turns");
    await user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(says()).toBe("Tuesday, 08:00 to 09:00: 0 turns");
    await user.keyboard("{Escape}");
    expect(says()).toMatch(/^Most on Monday/);
    const panel = within(map.parentElement!.parentElement!);
    await user.click(panel.getByRole("button", { name: "Show as a table" }));
    expect(screen.getByRole("row", { name: /^14:00/ }).textContent).toBe("14:000050000");
  });

  it("keeps the numbers where the rest cannot be read", async () => {
    open("/chats/usage", {
      "/chats/adoption": new Failure(500, { message: "It took too long." }),
    });
    expect(await screen.findByText(/It took too long/, {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Turns" })).toBeTruthy();
  });

  it("shows the first of many people, and all on request", async () => {
    const { people } = usage();
    const many = Array.from({ length: 14 }, (_, index) => ({
      ...people[0]!,
      id: `p${index}`,
      person: `Person ${index}`,
      email: "",
    }));
    const { user } = open("/chats/usage", { ...answers, "/chats/usage": usage({ people: many }) });
    await screen.findByRole("link", { name: "Person 9" });
    expect(screen.queryByRole("link", { name: "Person 10" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show all 14" }));
    expect(screen.getByRole("link", { name: "Person 13" })).toBeTruthy();
  });

  it("says that nobody used them", async () => {
    const { totals } = usage();
    open("/chats/usage?time=7d", {
      ...answers,
      "/chats/usage": usage({ totals: { ...totals, turns: 0 } }),
    });
    expect(await screen.findByText("Nobody used the chats in this time.")).toBeTruthy();
  });
});
