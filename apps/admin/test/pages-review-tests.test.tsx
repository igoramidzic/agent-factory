// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { testCase, testCaseDetail } from "./review-answers";
import { rowOf, said, section, where } from "./open";
import { visit, button } from "./review-pages";

describe("the test pull requests", () => {
  const bank = { id: "bank", name: "Bank", language: "Go", about: "Moves money" };
  const bug = testCase("x").bugs[0]!;
  const tests = () => [
    testCase("shop/a", { title: "Add the tax" }),
    testCase("shop/b", { title: "Drop it", bugs: [], falseAlarms: 0 }),
    testCase("bank/a", {
      title: "Pay",
      codebase: bank,
      bugs: [{ ...bug, found: { count: 0, of: 4 } }],
    }),
    testCase("bank/b", {
      title: "Pay later",
      codebase: bank,
      reviews: 0,
      falseAlarms: 0,
      bugs: [{ ...bug, found: { count: 0, of: 0 } }],
    }),
  ];

  it("are listed by codebase, with how often their bugs are found", async () => {
    const { user } = visit("/reviews/evaluations/tests", { "/evaluations/cases": tests() });
    await screen.findByRole("heading", { name: "Shop" });
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(said(rowOf("Add the tax"))).toMatch(
      /40.*1 of high severity.*1 of low severity.*50% 4 of 8.*1 never found.*0\.5.*4$/,
    );
    expect(said(rowOf("Drop it"))).toContain("None");
    expect(said(rowOf("Pay"))).toContain("Never found");
    expect(said(rowOf("Pay later"))).toContain("Not tried yet");
    const titles = () => {
      const links = screen.getAllByRole("link").filter((link) => "row" in link.dataset);
      return links.map(({ textContent }) => textContent);
    };
    await user.click(button("Hardest first"));
    expect(titles()).toEqual(["Pay", "Add the tax", "Drop it", "Pay later"]);
    expect(where()).toBe("/reviews/evaluations/tests?order=hardest");
    await user.click(screen.getByRole("combobox", { name: "Codebase" }));
    await user.click(await screen.findByRole("option", { name: "Bank" }));
    expect(titles()).toEqual(["Pay", "Pay later"]);
    await user.click(button("By codebase"));
    expect(screen.queryByRole("heading", { name: "Shop" })).toBeNull();
    expect(titles()).toEqual(["Pay", "Pay later"]);
  });

  it("can be told apart by what they stand for", async () => {
    const { user } = visit("/reviews/evaluations/tests", {
      "/evaluations/cases": [
        ...tests(),
        testCase("shop/new", { title: "A new shop", group: "large" }),
        testCase("cloud/a", {
          title: "A second region",
          group: "infrastructure",
          codebase: { id: "cloud", name: "Cloud", language: "Terraform", about: "Runs things" },
        }),
      ],
    });
    // It stands among the small ones of its codebase.
    expect(said((await screen.findByRole("link", { name: "A new shop" })).closest("td")!)).toBe(
      "A new shopLarge",
    );
    const choose = async (name: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await choose("Kind", "Infrastructure");
    const main = within(screen.getByRole("main"));
    expect(main.getAllByRole("heading", { level: 2 }).map(said)).toEqual(["Cloud"]);
    await choose("Codebase", "Shop");
    expect(screen.getByText("There is no such pull request.")).toBeTruthy();
    expect(where()).toBe("/reviews/evaluations/tests?kind=infrastructure&codebase=shop");
  });

  it("show their bugs, the change with a mark on each, and what models said", async () => {
    const { user, asked } = visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail(),
    });
    expect(await screen.findByRole("heading", { name: "Add the tax" })).toBeTruthy();
    expect(asked("/evaluations/case")[0]!.query).toEqual({ id: "shop/a" });
    const bugs = section("2 planted bugs").getAllByRole("listitem").map(said);
    expect(bugs[0]).toMatch(/^Bug 1High.*Logic\. To be seen in the change itself\.Found in 4 of 4/);
    expect(bugs[1]).toMatch(/^Bug 2Low.*in another file\.No model has found this yet/);
    expect(section("Who found what").getAllByRole("row").map(said)[1]).toMatch(/4\/40\/40\.54$/);
    expect(screen.getByText("It has no description.")).toBeTruthy();
    const file = button(/^src\/total\.ts/);
    expect(said(file)).toBe("src/total.ts+1 −1");
    // The mark stands on the line of the bug, and nowhere else.
    expect(
      screen
        .getAllByText("Bug 1", { selector: ".sticky" })
        .map((mark) => said(mark.parentElement!)),
    ).toEqual(["2+return sum + tax + tax;Bug 1"]);
    await user.click(file);
    expect(screen.queryByText(/return sum;/)).toBeNull();
    expect(
      screen.getByText("1 more file with 900 new lines, which only make the change bigger."),
    ).toBeTruthy();
    const known = section("What else may be said about it").getAllByRole("listitem").map(said);
    expect(known).toEqual([
      "False alarmThe sum can be nullIt starts at 0.",
      "Right, not plantedThere is no testThere is none.",
    ]);
    expect(screen.getByRole("link", { name: "It rounds down" }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/t3",
    );
  });

  it("mark the words of the author that the change does not keep", async () => {
    const [first, second] = testCaseDetail().planted;
    const goal = { ...first!, kind: "goal" as const };
    visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail({
        request: {
          title: "Add the tax",
          author: "noor",
          branch: "tax",
          description: "Adds the tax.\n\n- It is in `total`\n- Old sums stay the same\n",
        },
        planted: [
          { ...goal, promise: "Old sums stay the same" },
          { ...second!, kind: "goal", promise: "It is in `total`" },
          // Nobody can see a mark for what stands in the title. Words that have one already name both bugs.
          { ...goal, id: "title", promise: "Add the tax" },
          { ...goal, id: "again", promise: "stay the same" },
        ],
        bugs: Array.from({ length: 4 }, () => testCaseDetail().bugs[0]!),
      }),
    });
    await screen.findByText(/Promise not kept\. To be seen in another file\./);
    expect(screen.getAllByText(/^The author wrote/).map(said)).toEqual([
      "The author wrote: “Old sums stay the same”",
      "The author wrote: “It is in total”",
      "The author wrote: “Add the tax”",
      "The author wrote: “stay the same”",
    ]);
    const request = section("The request");
    expect(request.getAllByRole("mark").map(said)).toEqual([
      "It is in total",
      "Old sums stay the same",
    ]);
    expect(said(request.getByText(/^Adds the tax/))).toBe(
      "Adds the tax.\n\n- It is in total Bug 2\n- Old sums stay the same Bug 1 Bug 4",
    );
  });

  it("may have no bug, and nobody may have tried them", async () => {
    visit("/reviews/evaluations/test?id=shop%2Fa", {
      "/evaluations/case": testCaseDetail({
        bugs: [],
        planted: [],
        known: [],
        models: [],
        others: [],
        reviews: 0,
      }),
    });
    expect(await screen.findByRole("heading", { name: "No bug was planted" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Who found what" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^What/ })).toBeNull();
  });
});
