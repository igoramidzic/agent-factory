// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { active, ago, failures, HOUR, turn, usage } from "./answers";
import { open, where } from "./open";

describe("the activity of the chats", () => {
  const answers = {
    "/chats/active": [],
    "/chats/failures": failures(),
    "/chats/turns": { rows: [], next: null },
  };

  it("shows who waits for what right now", async () => {
    open("/chats", {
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
    expect(command).toMatch(/Working.*Sam a subagent.*Running a command.*openai:gpt-6.*1\smin/);
  });

  it("says that nothing is wrong", async () => {
    open("/chats", {
      ...answers,
      "/chats/failures": failures({
        answered: 0,
        failed: 0,
        stopped: 0,
        speed: {
          total: { half: null, most: null },
          first: { half: null, most: null },
          queue: { half: null, most: null },
        },
      }),
    });
    expect(await screen.findByText("No chat is doing anything at the moment.")).toBeTruthy();
    expect(await screen.findByText("No answer failed in this time.")).toBeTruthy();
    expect(screen.getByText("No chat ran a command in this time.")).toBeTruthy();
    expect(await screen.findByText("No chat has had an answer yet.")).toBeTruthy();
  });

  it("explains what failed lately, and how long people waited", async () => {
    const { user, asked } = open("/chats", {
      ...answers,
      "/chats/failures": failures({
        reasons: [{ kind: "model_request_failed", count: 3, people: 2, lastAt: ago(2.5 * HOUR) }],
        commands: {
          count: 900,
          wait: { half: 900, most: 12_000 },
          failures: [
            { failure: "setup", count: 5 },
            { failure: "new" as "setup", count: 1 },
          ],
        },
        pushes: { published: 8, blocked: 1, uncertain: 2 },
      }),
    });
    const cause = (await screen.findByText("The request to the model failed")).closest("li")!;
    expect(cause.textContent).toMatch(/^3.*Look at the quota.*2 people, last 2 h ago$/);
    expect(screen.getByText("Dependencies could not be installed")).toBeTruthy();
    // A reason that this version does not know is better than none.
    expect(screen.getByText("new")).toBeTruthy();
    expect(screen.getByText(/^900 commands in all/).textContent).toMatch(/within 900\sms, and/);
    expect(screen.getByText(/^Chats pushed 8 changes/).textContent).toMatch(
      /1 was refused by the host.*Of 2 nobody knows/,
    );
    expect(screen.getByText("4% of all that ended")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "30 days" }));
    await waitFor(() => expect(asked("/chats/failures").at(-1)!.query.days).toBe("30"));
  });

  it("lists the latest answers, older ones on request", async () => {
    const { user, asked } = open("/chats?person=p1", {
      ...answers,
      "/chats/turns": ({ query }) =>
        query.before
          ? { rows: [turn("7", { outcome: "stopped", tokens: null })], next: null }
          : { rows: [turn("9"), turn("8", { outcome: "failed", failure: "timeout" })], next: "8" },
    });
    expect(await screen.findByRole("heading", { name: "Latest answers for Sam" })).toBeTruthy();
    const list = screen
      .getByRole("heading", { name: "Latest answers for Sam" })
      .closest("section")!;
    const rows = () => within(list).getAllByRole("row").slice(1);
    expect(rows()[0]!.textContent).toMatch(/1 min ago.*Answered.*42\ss.*120K800$/);
    expect(rows()[1]!.textContent).toContain("The answer took too longChat c1");
    await user.click(screen.getByRole("button", { name: "Show older ones" }));
    await waitFor(() => expect(rows().length).toBe(3));
    expect(asked("/chats/turns").at(-1)!.query).toEqual({ person: "p1", before: "8" });
    expect(screen.queryByRole("button", { name: "Show older ones" })).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Failed" }));
    await waitFor(() => expect(asked("/chats/turns").at(-1)!.query.outcome).toBe("failed"));
    await user.click(screen.getByRole("button", { name: "Show everybody" }));
    expect(where()).toBe("/chats?outcome=failed");
  });
});

describe("the usage of the chats", () => {
  it("counts people, turns and tokens, day by day and for each", async () => {
    const { user, asked } = open("/chats/usage", {
      "/chats/usage": usage({ side: { answers: 1, tokens: 700 } }),
      "/chats/active": [],
      "/chats/failures": failures(),
      "/chats/turns": { rows: [], next: null },
    });
    expect(await screen.findByText("of 9 with an account")).toBeTruthy();
    expect(screen.getByText("3 started in this time")).toBeTruthy();
    expect(screen.getByText("80% of the reading from the cache")).toBeTruthy();
    expect(screen.getByText(/people asked 1 question on the side/)).toBeTruthy();
    const chart = screen.getByRole("group", { name: "Turns by day" });
    chart.focus();
    await user.keyboard("{End}");
    expect(within(chart).getByRole("status").textContent).toBe(
      "Mon, 2 Mar 2026: 17 Answered, 2 Stopped, 1 Failed",
    );
    expect(screen.getByText("Default")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(asked("/chats/usage").at(-1)!.query.days).toBe("7"));
    // From a person to what went on with their chats.
    await user.click(screen.getByRole("link", { name: "Sam" }));
    expect(where()).toBe("/chats?person=p1");
  });

  it("shows the first of many people, and all on request", async () => {
    const { people } = usage();
    const many = Array.from({ length: 14 }, (_, index) => ({
      ...people[0]!,
      id: `p${index}`,
      person: `Person ${index}`,
      email: "",
    }));
    const { user } = open("/chats/usage", { "/chats/usage": usage({ people: many }) });
    await screen.findByRole("link", { name: "Person 9" });
    expect(screen.queryByRole("link", { name: "Person 10" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show all 14" }));
    expect(screen.getByRole("link", { name: "Person 13" })).toBeTruthy();
  });

  it("says that nobody used them", async () => {
    const { totals } = usage();
    open("/chats/usage?days=7", { "/chats/usage": usage({ totals: { ...totals, turns: 0 } }) });
    expect(await screen.findByText("Nobody used the chats in this time.")).toBeTruthy();
  });
});
