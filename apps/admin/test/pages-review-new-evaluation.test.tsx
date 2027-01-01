// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { modelName } from "@af/core/model-name";
import { cell, evaluationDetail, OPUS, pullRequest, setup, SONNET } from "./review-answers";
import { comeBack, Failure, type open, said, where } from "./open";
import { visit, button } from "./review-pages";

describe("a new evaluation", () => {
  const at = "/reviews/evaluations/new";
  const show = (address = at, more: Parameters<typeof open>[1] = {}) =>
    visit(address, { "/evaluations/setup": setup(), ...more });
  /** What stands next to the button that starts it. */
  const summary = () => screen.getByRole("complementary", { name: "This evaluation" });
  const status = () => said(within(summary()).getByRole("status"));
  const choose = (name: string) => screen.getByRole("radio", { name });
  const reviewer = (name: string) =>
    within(screen.getByRole("radiogroup", { name: "Which model?" })).getByRole("radio", { name });
  const JUDGES = { name: "Who grades the findings?" };
  const judge = (name: string) =>
    within(screen.getByRole("radiogroup", JUDGES)).getByRole("radio", { name });
  const box = (name: string) => screen.getByRole("checkbox", { name });
  const ready = () => screen.findByRole("radiogroup", { name: "What do you want to know?" });
  const effort = (model: string, name: string) =>
    within(screen.getByRole("group", { name: `Effort of ${model}` })).getByRole("button", { name });

  it("checks the model in use on all usual pull requests, and says what it takes", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": { id: "e7" },
      "/evaluations/e7": evaluationDetail({ id: "e7" }),
    });
    await ready();
    expect(choose("Check a reviewer")).toHaveProperty("checked", true);
    expect(choose("Full")).toHaveProperty("checked", true);
    expect(reviewer(modelName(SONNET.model))).toHaveProperty("checked", true);
    expect(button("Low").ariaPressed).toBe("true");
    // What the other two take is known, but it is not what all of it costs.
    await waitFor(() =>
      expect(status()).toBe(
        "3 reviewsClaude Sonnet 5.6 (low) on 3 pull requestsIts cost and time are not known yet, because 1 of its 3 pull requests was never tried before.",
      ),
    );
    // Nothing else is needed.
    await user.click(reviewer(modelName(OPUS.model)));
    // The effort is on the card of whichever is chosen.
    expect(screen.getAllByRole("group", { name: /^Effort of/ })).toHaveLength(1);
    await user.click(effort(modelName(OPUS.model), "High"));
    await user.click(button("Start"));
    await waitFor(() => expect(where()).toBe("/reviews/evaluations/e7"));
    expect(asked("/evaluations").find(({ body }) => body)!.body).toMatchObject({
      kind: "reviews",
      repeats: 1,
      ...OPUS,
      effort: "high",
      tokenLimit: null,
    });
  });

  it("says what it takes once all of its pull requests were tried", async () => {
    const { usual, cases } = setup();
    show(at, {
      "/evaluations/setup": setup({
        usual: cases.map(({ id }) => ({ ...usual[0]!, caseId: id })),
      }),
    });
    await ready();
    await waitFor(() =>
      expect(status()).toMatch(/on 3 pull requestsAbout 120K tokens, or \$0\.36, and .+\.$/),
    );
    expect(status()).not.toContain("not known");
  });

  it("has every choice that somebody can make", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": { id: "e7" },
      "/evaluations/e7": evaluationDetail({ id: "e7" }),
    });
    await ready();
    await user.click(reviewer(modelName(OPUS.model)));
    // Whoever changes the model in between keeps the effort.
    await user.click(effort(modelName(OPUS.model), "High"));
    await user.click(reviewer(modelName(SONNET.model)));
    expect(effort(modelName(SONNET.model), "High").ariaPressed).toBe("true");
    await user.click(reviewer(modelName(OPUS.model)));
    await user.click(screen.getByText("More options"));
    await user.click(button("2"));
    expect(status()).toMatch(
      /^6 reviewsClaude Opus 5\.6 \(high\) on 3 pull requests, 2 times each/,
    );
    // It is the judge as well, which nobody should overlook.
    expect(
      screen.getByText(
        "This model is also the reviewer, so it would grade its own work and may be too kind.",
      ),
    ).toBeTruthy();

    // The list of pull requests is only there for whoever wants to choose.
    expect(screen.queryByRole("checkbox", { name: "Standard" })).toBeNull();
    await user.click(choose("My own choice"));
    expect(box("Standard").ariaChecked).toBe("true");
    // One pull request of a group can be left out.
    await user.click(button("The pull requests of Standard"));
    const [drop, pay] = [/^Drop the tax ?Shop/, /^Pay ?Bank/].map((name) =>
      screen.getByRole("checkbox", { name }),
    );
    await user.click(drop!);
    expect(pay!.ariaChecked).toBe("true");
    expect(box("Standard").ariaChecked).toBe("mixed");
    await user.click(box("The same bugs in ever larger changes"));
    await user.click(button("The pull requests of Standard"));
    expect(screen.queryByRole("checkbox", { name: /^Drop the tax/ })).toBeNull();

    // The judge is always in view, and another one than usual has its price.
    expect(judge(modelName(OPUS.model))).toHaveProperty("checked", true);
    expect(judge(modelName(OPUS.model)).closest("label")!.textContent).toMatch(
      /anthropic, the usual judge$/,
    );
    await user.click(judge(modelName(SONNET.model)));
    expect(
      screen.getByText(
        "This is not the usual judge, so you cannot fairly compare its scores with earlier ones.",
      ),
    ).toBeTruthy();
    const limit = screen.getByRole("textbox", { name: "Token limit" });
    await user.type(limit, "x");
    expect(status()).toBe("The token limit is not a number.");
    expect(button("Start")).toHaveProperty("disabled", true);
    await user.clear(limit);
    await user.type(limit, "0.05");
    expect(status()).toContain("It needs more tokens than its limit, so it will stop early.");
    expect(said(summary())).toContain("JudgeClaude Sonnet 5.6Token limit50K tokensStart");
    const name = screen.getByRole("textbox", { name: "Name" });
    // Without a name it is called after its model.
    expect(name.getAttribute("placeholder")).toBe("Claude Opus 5.6 (high)");
    await user.type(name, " A closer look ");
    await user.click(button("Start"));
    await waitFor(() => expect(where()).toBe("/reviews/evaluations/e7"));
    expect(asked("/evaluations").find(({ body }) => body)!.body).toEqual({
      name: "A closer look",
      kind: "reviews",
      judge: SONNET.model,
      repeats: 2,
      ...OPUS,
      effort: "high",
      tokenLimit: 50_000,
      cases: ["shop/a", "bank/a", "change-size/shop-0", "change-size/shop-1"],
    });
  });

  it("says what is missing, and what is too much", async () => {
    const { user } = show(at, { "/evaluations/setup": setup({ most: 2 }) });
    await ready();
    expect(status()).toBe("One evaluation can have 2 reviews. These are 3.");
    await user.click(choose("My own choice"));
    await user.click(box("Standard"));
    expect(status()).toBe("Choose at least one pull request.");
  });

  it("asks for a model while nobody knows which one is in use", async () => {
    show(at, { "/evaluations/setup": setup({ inUse: null }) });
    await ready();
    expect(status()).toBe("Choose a model.");
    expect(screen.queryByRole("group", { name: /^Effort/ })).toBeNull();
  });

  it("stays as somebody left it when the page cannot ask again", async () => {
    let broken = false;
    const message = "Something went wrong here. The log says what.";
    const { user } = show(at, {
      "/evaluations/setup": () => (broken ? new Failure(500, { message }) : setup()),
    });
    await user.click((await ready()) && reviewer(modelName(OPUS.model)));
    broken = true;
    await comeBack();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(reviewer(modelName(OPUS.model))).toHaveProperty("checked", true);
  });

  it("can try a model as a judge, on what has a known grade", async () => {
    const { user, asked } = show(at, {
      "POST /evaluations": new Failure(400, { message: "Name a model that is there." }),
    });
    await ready();
    await user.click(choose("Try a judge"));
    expect(where()).toBe("/reviews/evaluations/new?kind=judges");
    expect(reviewer(modelName(OPUS.model))).toHaveProperty("checked", true);
    expect(screen.queryByRole("radiogroup", JUDGES)).toBeNull();
    expect(screen.queryByRole("group", { name: /^Effort/ })).toBeNull();
    await user.click(choose("My own choice"));
    await user.click(button("The pull requests of Standard"));
    expect(screen.queryByRole("checkbox", { name: /^Drop the tax/ })).toBeNull();
    expect(status()).toBe(
      "2 gradingsClaude Opus 5.6 on 2 pull requestsIts cost and time are not known yet, because none of its pull requests was tried before.",
    );
    await user.click(button("Start"));
    expect(await screen.findByText("Name a model that is there.")).toBeTruthy();
    expect(asked("/evaluations").at(-1)!.body).toMatchObject({
      kind: "judges",
      judge: null,
      model: OPUS.model,
      effort: null,
      cases: ["shop/a", "bank/a"],
    });
    // Back among the reviewers the form begins anew.
    await user.click(choose("Check a reviewer"));
    expect(where()).toBe("/reviews/evaluations/new");
    expect(screen.getByRole("radiogroup", JUDGES)).toBeTruthy();
  });

  it("can be like an earlier one, as far as that is still possible", async () => {
    show(`${at}?like=e1`, {
      "/evaluations/e1": evaluationDetail({
        judge: "openai:gone",
        tokenLimit: 3_000_000,
        ...OPUS,
        effort: "high",
        cases: [pullRequest("shop/b"), pullRequest("shop/gone")],
        cells: [cell("shop/b", { repeat: 3 })],
      }),
    });
    await ready();
    // One of its pull requests is gone, and so is its judge.
    expect(status()).toMatch(/^3 reviewsClaude Opus 5\.6 \(high\) on 1 pull request, 3 times each/);
    expect(choose("Check a reviewer")).toHaveProperty("checked", true);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "A first look");
    expect(screen.getByRole("textbox", { name: "Token limit" })).toHaveProperty("value", "3");
    expect(judge(modelName(OPUS.model))).toHaveProperty("checked", true);
  });

  it("asks for another model if that of an earlier one is gone", async () => {
    show(`${at}?like=e1`, { "/evaluations/e1": evaluationDetail({ model: "openai:gone" }) });
    await ready();
    expect(status()).toBe("Choose a model.");
  });

  it("offers a quick selection of each kind, and warns of a judge that grades itself", async () => {
    const [kinds, some] = [
      ["standard", "large", "infrastructure", "repository"] as const,
      Array.from({ length: 12 }, (_, index) => index),
    ];
    const cases = kinds.flatMap((group) =>
      some.map((index) => ({
        ...setup().cases[0]!,
        id: `${group}/${index}`,
        title: `${group} ${index}`,
        group,
        bugs: index % 4 ? 2 : 0,
      })),
    );
    const { user } = show(at, { "/evaluations/setup": setup({ cases }) });
    await ready();
    expect(status()).toMatch(/^48 reviews/);
    await user.click(choose("Quick"));
    expect(status()).toMatch(/^18 reviewsClaude Sonnet 5\.6 \(low\) on 18 pull requests/);
    // Whoever wants to choose begins with those.
    await user.click(choose("My own choice"));
    expect(screen.getByText("18 chosen")).toBeTruthy();
    const taken = screen.getAllByRole("button", {
      name: /^The pull requests of/,
    });
    expect(taken.map(said)).toEqual(["10 of 12", "2 of 12", "4 of 12", "2 of 12"]);
    // About one in four has no bug, as among all of them.
    await user.click(button("The pull requests of Infrastructure"));
    const chosen = screen.getAllByRole("checkbox", { name: /^infrastructure \d/, checked: true });
    expect(chosen.filter((box) => said(box.closest("label")!).includes("no bug"))).toHaveLength(1);

    const warning = /^This model is also the reviewer/;
    expect(screen.queryByText(warning)).toBeNull();
    // Its line is always there, so that nothing on the page moves.
    expect(screen.getByText(/^Use the same judge/)).toBeTruthy();
    await user.click(judge(modelName(SONNET.model)));
    expect(
      screen.getByText(
        "This model would grade its own work, and you cannot fairly compare its scores with earlier ones.",
      ),
    ).toBeTruthy();
    await user.click(judge(modelName(OPUS.model)));
    await user.click(reviewer(modelName(OPUS.model)));
    expect(screen.getByText(warning)).toBeTruthy();
    await user.click(choose("Full"));
    expect(status()).toMatch(/^48 reviews/);
    expect(screen.queryByRole("button", { name: /^The pull requests of/ })).toBeNull();
  });

  it("begins as always if that one is gone", async () => {
    show(`${at}?like=e1`, { "/evaluations/e1": new Failure(404, { message: "Gone." }) });
    await ready();
    expect(status()).toMatch(/^3 reviewsClaude Sonnet 5\.6 \(low\) on 3 pull requests/);
  });
});
