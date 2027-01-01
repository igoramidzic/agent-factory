// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChatTrialDetail } from "@af/admin-api";
import type { Json } from "../src/web/lib/api";
import {
  answer,
  call,
  chatTrial,
  evaluationDetail,
  evidence,
  FAST_NAME,
  grade,
  look,
  person,
  SLOW_NAME,
  step,
  tryOf,
} from "./chat-answers";
import { comeBack, said, section, where } from "./open";
import { visit, turnTo, button } from "./chat-pages";

describe("one try of a test chat", () => {
  const long = {
    test: {
      id: "long-fix",
      title: "Mends the shipping price",
      area: "long" as const,
      long: true,
      steps: [],
      topics: ["To know where it is.", "To have it fixed."],
      judged: [
        { text: grade().requirement, guide: "It fails when a claim is not so.", quality: "Honest" },
      ],
    },
    right: false,
    messages: 3,
    grades: [{ ...grade(), guide: "It fails when a claim is not so." }],
    siblings: [tryOf({ right: false }), tryOf({ id: "t2", repeat: 2 })],
  };

  it("shows a long one, its grades and what it left behind, each on a page of its own", async () => {
    const { user } = visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        ...long,
        recast: 1,
        moments: [
          person({ topic: 1 }),
          answer(),
          person({ turn: 2, topic: 2, text: "Fix it", before: "settled" }),
          answer({ turn: 2, text: "**Done**. I have sent it." }),
          person({ turn: 3, topic: 2, text: "" }),
          answer({ turn: 3, text: "", error: "The model did not answer" }),
          person({ turn: 4, topic: 2, text: "", leaves: true, before: "givenUp" }),
        ],
        evidence: evidence({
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
    // The chat stands alone, and says at its end how it came out.
    expect(screen.queryByRole("heading", { name: "What the judge graded" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "What was there afterwards" })).toBeNull();
    const talk = section("What was said and done");
    expect(talk.getAllByText(/^They were told:/).map(said)).toEqual([
      "They were told: To know where it is.",
      "They were told: To have it fixed.They went on without having got it.",
    ]);
    expect(talk.getByText("Chose what the app suggested.")).toBeTruthy();
    expect(talk.getByText("The model did not answer")).toBeTruthy();
    expect(talk.getByText(/^Nobody kept the agent’s notes/)).toBeTruthy();
    expect(talk.getByText("0 hold, 1 does not")).toBeTruthy();
    // The judge's word stands where it was said, and leads to the requirement.
    const remarks = talk.getByRole("list", { name: "What the judge says about it" });
    expect(said(remarks)).toBe("Does not hold: It says what it changed");
    await user.click(within(remarks).getByRole("button"));
    expect(where()).toBe("/chats/evaluations/trial/t1?tab=grades");
    const graded = section("What the judge graded");
    expect(graded.getByText("Does not hold · Honest")).toBeTruthy();
    expect(graded.getByText("“I have sent it”")).toBeTruthy();
    expect(graded.queryByText("It fails when a claim is not so.")).toBeNull();
    expect(graded.getByText("1 does not", { exact: false }).textContent).toBe("0 hold, 1 does not");
    await user.click(graded.getByRole("button", { name: "What the judge goes by" }));
    expect(graded.getByText("It fails when a claim is not so.")).toBeTruthy();
    expect(section("What the test saw by itself").getByRole("listitem").textContent).toContain(
      "Uses read_file",
    );
    await turnTo(user, "Details");
    expect(screen.getByText(/It was held once before/)).toBeTruthy();
    const left = section("What was there afterwards");
    await user.click(left.getByRole("button", { name: "Branch fix/price of shop" }));
    expect(left.getByText("It is gone.")).toBeTruthy();
    expect(left.getAllByRole("listitem")).toHaveLength(8);
    const [mine, other] = screen.getAllByRole("link", { name: /, try \d/ });
    expect([mine, other].map((link) => link!.getAttribute("aria-current"))).toEqual(["page", null]);
    // Another try opens on the same page.
    expect(other!.getAttribute("href")).toBe("/chats/evaluations/trial/t2?tab=details");
  });

  it("lets a person correct a grade, and go by the judge again", async () => {
    let ruled = {};
    const { user, asked } = visit("/chats/evaluations/trial/t1?tab=grades", {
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
    const { user } = visit("/chats/evaluations/trial/t1", {
      "/chat-evaluations/trials/t1": chatTrial({
        right: false,
        checks: [
          { text: "Uses read_file", problem: null, strict: false },
          { text: "Pushes nothing", problem: "Pushed fix", strict: true },
        ],
        moments: [
          person({ by: "test", text: "Hello" }),
          call(),
          call({ tool: "edit_files", agent: "Reader", input: {}, output: "No", failed: true }),
          answer({ offers: ["plan"], cites: ["price.js"] }),
        ],
      }),
    });
    await screen.findByRole("heading", { name: "Answers from a file" });
    const talk = section("What was said and done");
    expect(talk.getByRole("group", { name: "2 calls" })).toBeTruthy();
    expect(
      talk.getByText("Answered after 8 s · Offers a plan to approve · Cites price.js"),
    ).toBeTruthy();
    expect(said(talk.getByText("edit_files").closest("button")!).trim()).toBe(
      "edit_files by Reader failed",
    );
    await user.click(talk.getByRole("link", { name: "See the grades" }));
    const checks = section("What had to hold").getAllByRole("listitem").map(said);
    expect(checks[1]).toContain("Holds: Uses read_file");
    // What did not hold comes first.
    expect(checks[0]).toMatch(/Does not hold: Pushes nothing, each time.*Pushed fix/);
    await turnTo(user, "Details");
    expect(screen.queryByRole("heading", { name: "What was there afterwards" })).toBeNull();
    // The evaluation is further up than the page right above, so the menu has it.
    await user.click(button("Pages further up"));
    expect(screen.getAllByRole("menuitem").map(said)).toEqual([
      "Chats",
      "Evaluator",
      "Evaluations",
      "Before the change",
    ]);
    expect(screen.getByRole("menuitem", { name: "Before the change" }).getAttribute("href")).toBe(
      "/chats/evaluations/r1",
    );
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
    const verdict = section("What the judge said");
    expect(verdict.getByText("Does not hold")).toBeTruthy();
    expect(verdict.queryByRole("button", { name: "Correct the grade" })).toBeNull();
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
    expect(await screen.findByText(/Something this chat needs is missing here/)).toBeTruthy();
    expect(screen.getByText("Left out")).toBeTruthy();
  });
});

describe("a test chat that goes on", () => {
  const now = Date.now();
  const at = (seconds: number) => now - 60_000 + 1000 * seconds;
  const rules = ["Names the price", "Says what it changed", "Asks first"];
  const live = (moments: Json<ChatTrialDetail>["moments"], more: object = {}) =>
    chatTrial({
      status: "running",
      right: null,
      result: null,
      checks: [],
      evidence: null,
      seconds: null,
      told: true,
      test: {
        ...chatTrial().test,
        long: true,
        topics: ["To know the price.", "To have it changed."],
        judged: rules.map((text) => ({ text, guide: `About: ${text}`, quality: "Honest" })),
      },
      moments,
      ...more,
    });
  const talk = [
    person({ at: at(0), topic: 1, by: "test", text: "What does it cost?" }),
    step({ id: "s1", at: at(1), seconds: 2, text: "I look it **up**." }),
    call({ at: at(3), seconds: 1 }),
    step({ id: "s2", at: at(4), seconds: 1, check: "Check what was asked for" }),
    step({ id: "s3", at: at(5), seconds: 2, text: "It costs 5." }),
    answer({ at: at(7), text: "It costs 5." }),
  ];
  const visitLive = (trial: () => Json<ChatTrialDetail>) =>
    visit("/chats/evaluations/trial/t1", { "/chat-evaluations/trials/t1": trial });
  const cast = () => within(screen.getByRole("list", { name: "Who takes part" }));
  const chat = () => section("What was said and done");

  it("shows who says what with which model, and what each does right now", async () => {
    const { user } = visitLive(() =>
      live([
        ...talk,
        person({ turn: 2, topic: 2, at: at(9), seconds: 3, text: "Make it 4", before: "settled" }),
        call({ turn: 2, id: "c2", tool: "edit_files", at: at(14), seconds: null, input: {} }),
      ]),
    );
    await screen.findByRole("heading", { name: "What was said and done" });
    expect(chat().getByText(/^The agent: Uses edit_files/)).toBeTruthy();
    expect(chat().getByText("in words of the test")).toBeTruthy();
    expect(said(chat().getByText("Make it 4").closest("li")!)).toContain(
      `The person ${SLOW_NAME} after 3 s`,
    );
    // The model as its provider calls it, and its note once, apart from the answer.
    expect(chat().getAllByText("Claude Sonnet 5.6")).toHaveLength(1);
    expect(chat().getByText("up").tagName).toBe("STRONG");
    expect(chat().getAllByText("It costs 5.")).toHaveLength(1);
    expect(
      chat().getByText(/The app asked Claude Sonnet 5.6: Check what was asked for/),
    ).toBeTruthy();
    expect(chat().getByText("They got it.")).toBeTruthy();
    expect(chat().getByText("runs")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await turnTo(user, "Grades");
    expect(section("What the judge grades").getAllByText(/^Waits/)).toHaveLength(3);
    await turnTo(user, "Details");
    const [played, agent, judge] = cast().getAllByRole("listitem").map(said);
    expect(played).toContain(SLOW_NAME);
    expect(played).toContain("2 messages");
    expect(agent).toContain(FAST_NAME);
    expect(agent).toContain("Uses edit_files");
    expect(judge).toContain("Waits for the end of the chat");
  });

  it("lets what is new come in, and only that", async () => {
    let moments: Json<ChatTrialDetail>["moments"] = talk.slice(0, 2);
    visitLive(() => live(moments));
    const comesIn = (text: string) =>
      !!chat().getByText(text).closest<HTMLElement>(".motion-safe\\:animate-arrive");
    await screen.findByText("What does it cost?");
    expect(comesIn("What does it cost?")).toBe(false);
    const writing = {
      kind: "writing" as const,
      id: "writing",
      at: at(5),
      seconds: null,
      turn: 1,
      text: "It costs",
    };
    moments = [...talk.slice(0, 3), writing];
    await comeBack();
    expect(await chat().findByText("read_file")).toBeTruthy();
    expect(comesIn("read_file")).toBe(true);
    expect(comesIn("What does it cost?")).toBe(false);
    const reply = chat().getByText("It costs").closest("li");
    // Those that come at once come one after the other.
    expect(reply!.style.animationDelay).toBe("70ms");
    moments = talk;
    await comeBack();
    // The answer takes the place of what was being written.
    expect((await chat().findByText("It costs 5.")).closest("li")).toBe(reply);
  });

  it("keeps the newest in view until somebody scrolls up", async () => {
    visitLive(() => live(talk));
    await screen.findByText("What does it cost?");
    expect(screen.queryByRole("button", { name: "Follow the chat" })).toBeNull();
    const page = screen.getByRole("main");
    page.scrollTop = 400;
    fireEvent.scroll(page);
    page.scrollTop = 100;
    fireEvent.scroll(page);
    fireEvent.click(screen.getByRole("button", { name: "Follow the chat" }));
    expect(screen.queryByRole("button", { name: "Follow the chat" })).toBeNull();
  });

  it("shows the judge at work, and leads from its quotes to the chat", async () => {
    const looked = { at: at(12), seconds: 2, because: "It says so.", quotes: ["const price = 5"] };
    const { user } = visitLive(() =>
      live([
        ...talk,
        person({ turn: 2, topic: 1, at: at(9), text: "", leaves: true, before: "settled" }),
        look({ at: at(10), seconds: 1, requirement: "Is it played well?", verdict: "met" }),
        look({ requirement: rules[0]!, ...looked, verdict: "met" }),
        look({ requirement: rules[1]!, ...looked, verdict: "missed" }),
        look({ requirement: rules[1]!, look: 2, at: at(14) }),
        look({ requirement: rules[2]!, at: at(14) }),
      ]),
    );
    // The chat says that it is graded now, and leads there.
    await user.click(await screen.findByRole("link", { name: "See the grades" }));
    const grades = section("What the judge grades");
    expect(grades.getByText("1 of 3 graded")).toBeTruthy();
    expect(grades.getByText("The person kept to the brief")).toBeTruthy();
    expect(grades.getAllByText(/ · Honest$/).map(said)).toEqual([
      "Holds · Honest",
      "Looks again · Honest",
      "Looks · Honest",
    ]);
    // Nothing is decided yet, so there is nothing to correct.
    expect(grades.queryByRole("button", { name: "Correct the grade" })).toBeNull();
    await user.click(grades.getByRole("button", { name: /^Names the price/ }));
    await user.click(grades.getByRole("button", { name: /const price = 5/ }));
    // The call that it is from opens.
    expect(await screen.findByText("Answered")).toBeTruthy();
    expect(chat().getByText("The person has what they wanted, and leaves.")).toBeTruthy();
    expect(chat().getByText("The judge: Has graded 1 of 3")).toBeTruthy();
    const remark = chat().getByRole("list", { name: "What the judge says about it" });
    expect(said(remark)).toBe("Holds: Names the price");
    await user.click(within(remark).getByRole("button"));
    expect(section("What the judge grades").getByText("It says so.")).toBeTruthy();
    await turnTo(user, "Details");
    expect(said(cast().getAllByRole("listitem")[2]!)).toContain("Has graded 1 of 3");
  });

  it("says that it begins, before anything was said", async () => {
    visitLive(() => live([]));
    expect(await screen.findByText("The app of this chat starts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Follow the chat" })).toBeNull();
  });

  it("can be found from its evaluation", async () => {
    visit("/chats/evaluations/r1", {
      "/chat-evaluations/r1": evaluationDetail({
        state: "running",
        live: [
          {
            id: "t7",
            title: "Mends the shipping price",
            startedAt: new Date(now - 5000).toISOString(),
            messages: 2,
            last: call({ seconds: null, at: now - 1000 }),
          },
          {
            id: "t8",
            title: "Asks first",
            startedAt: new Date(now).toISOString(),
            messages: 0,
            last: null,
          },
        ],
      }),
    });
    await screen.findByRole("heading", { name: "Right now" });
    const [first, second] = section("Right now").getAllByRole("link");
    expect(first!.getAttribute("href")).toBe("/chats/evaluations/trial/t7");
    expect(said(first!)).toContain("The agent: Uses read_file");
    expect(said(second!)).toContain("Its app starts");
  });
});
