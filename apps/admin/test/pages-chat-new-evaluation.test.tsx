// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  chatSetup,
  evaluationDetail,
  FAST,
  FAST_NAME,
  longRow,
  SLOW,
  SLOW_NAME,
  use,
} from "./chat-answers";
import { Failure, said, where } from "./open";
import { visit, button, card } from "./chat-pages";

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
