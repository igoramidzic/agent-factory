// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ago, HOUR, listed, MINUTE } from "./answers";
import { graded, grading } from "./review-answers";
import { said, section } from "./open";
import { visit, button } from "./review-pages";

describe("the grading", () => {
  const at = "/reviews/evaluations/grading";

  it("tells how far the judge can be trusted, and what to look at", async () => {
    const { user, asked } = visit(at, {
      "/evaluations/grading": grading(),
      "/evaluations/findings": ({ query }) =>
        query.filter === "ruled"
          ? listed(
              graded({
                id: "g2",
                ruling: "false",
                ruledBy: null,
                ruledAt: ago(HOUR + MINUTE),
                ruledBecause: "It does not.",
              }),
            )
          : listed(graded()),
    });
    const stat = async (label: string) =>
      said((await screen.findByText(label, { selector: "dt" })).parentElement!);
    expect(await stat("Judge in use")).toContain("Claude Opus 5.6");
    expect(await stat("Wrong ones seen through")).toContain("97%31 of 32");
    expect(await stat("People agreed with it")).toContain("75%3 of 4 findings");
    const open = section("Findings for a person to look at");
    const card = said(await open.findByRole("listitem"));
    expect(card).toMatch(/^Not sure.*a\.ts:3 in shop\/a, said by Claude Sonnet 5\.6/);
    expect(open.getByRole("link", { name: "Claude Sonnet 5.6" }).getAttribute("href")).toBe(
      "/reviews/evaluations/trial/t3",
    );
    await user.click(button("Graded by people"));
    const ruled = section("Findings that people have graded");
    await waitFor(() =>
      expect(said(ruled.getByRole("listitem"))).toMatch(
        /^False alarm.*Somebody graded it 1 h ago: False alarm\. It does not\./,
      ),
    );
    expect(asked("/evaluations/findings").at(-1)!.query).toEqual({ filter: "ruled", skip: "0" });
  });

  it("lets a person check a random sample with one click for each", async () => {
    const mine = graded({
      verdict: "found",
      bugs: ["twice"],
      because: "The same line.",
      planted: [{ id: "twice", title: "The tax counts twice" }],
    });
    let ruled = false;
    const { user, asked } = visit(`${at}?evaluation=e1`, {
      "/evaluations/grading": grading(),
      "/evaluations/findings": ({ query }) =>
        query.filter === "sample"
          ? listed(
              ruled
                ? { ...mine, ruling: "found", ruledBugs: ["twice"], ruledAt: ago(MINUTE) }
                : mine,
              // There is nothing that somebody could agree with.
              graded({ id: "g2" }),
            )
          : listed(),
      "POST /evaluations/findings/g1": () => {
        ruled = true;
        return {};
      },
    });
    await user.click(await screen.findByRole("button", { name: "Random sample" }));
    const sample = section("Is the judge right?");
    const right = await sample.findAllByRole("button", { name: "The judge is right" });
    expect(right).toHaveLength(1);
    expect(asked("/evaluations/findings").at(-1)!.query).toEqual({
      filter: "sample",
      evaluation: "e1",
      skip: "0",
    });
    await user.click(right[0]!);
    expect(await sample.findByText(/^Somebody graded it/)).toBeTruthy();
    expect(asked("/evaluations/findings/g1").map(({ body }) => body)).toEqual([
      { verdict: "found", bugs: ["twice"], because: "" },
    ]);
    expect(sample.queryByRole("button", { name: "The judge is right" })).toBeNull();
  });

  it("says that no judge was tried, and that there is nothing to look at", async () => {
    visit(at, {
      "/evaluations/grading": grading({
        inUse: null,
        judges: [],
        people: { count: 0, of: 0 },
        open: 0,
      }),
      "/evaluations/findings": listed(),
    });
    expect(
      await screen.findByText(/^No model was tried as a judge yet\. There are 55 findings/),
    ).toBeTruthy();
    expect(await screen.findByText("There is nothing to look at right now.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Try a model as a judge" }).getAttribute("href")).toBe(
      "/reviews/evaluations/new?kind=judges",
    );
  });
});
