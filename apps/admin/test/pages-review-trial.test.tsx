// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ago, MINUTE } from "./answers";
import { trialDetail, trialFinding } from "./review-answers";
import { Failure, type open, said, section } from "./open";
import { visit, button } from "./review-pages";

describe("one review", () => {
  const show = (detail = trialDetail(), more: Parameters<typeof open>[1] = {}) =>
    visit("/reviews/evaluations/trial/t1", { "/evaluations/trials/t1": detail, ...more });

  it("tells what it found, what it missed and what the judge made of it", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "Add the tax" })).toBeTruthy();
    expect(said(screen.getByText(/^Reviewed by/))).toMatch(
      /^Reviewed by Claude Sonnet 5\.6 ?low, try 2$/,
    );
    const fact = (label: string) =>
      said(screen.getByText(label, { selector: "dt" }).nextElementSibling!);
    expect(fact("Planted bugs found")).toBe("50% 1 of 2");
    expect(fact("False alarms")).toBe("1");
    expect(fact("Tokens")).toBe(
      "32,00030,000 read, 20,000 of them from the cache, and 2,000 written",
    );
    expect(fact("Judge")).toBe("Claude Opus 5.610,000 tokens");
    expect(screen.queryByText("Given to it")).toBeNull();
    const bugs = section("What it should have found").getAllByRole("listitem").map(said);
    expect(bugs[0]).toBe("FoundHighThe tax counts twice");
    // What was missed is told in full.
    expect(bugs[1]).toBe("MissedLowIt comes lateOf late.");
    const findings = section("What it said").getAllByRole("listitem").map(said);
    expect(findings[0]).toMatch(
      /^Planted bugHigh.*src\/total\.ts:8.*The judge: It names the same line\.It reports: The tax counts twice/,
    );
    expect(findings[1]).toMatch(/^False alarmLow.*The judge: It is the name that all use\./);
    expect(
      screen.getByText("It dropped 1 other finding itself, after a second look."),
    ).toBeTruthy();
    expect(section("What else it read").getByText("src/tax.ts")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Look at the change" }).getAttribute("href")).toBe(
      "/reviews/evaluations/test?id=shop%2Fa",
    );
  });

  it("warns of what a person has to know about it", async () => {
    show(
      trialDetail({
        served: ["claude-sonnet-5-6", "claude-opus-4-8"],
        shown: 0.62,
        changed: true,
        omitted: [{ path: "src/z.ts", why: "size" }],
      }),
    );
    expect(
      await screen.findByText(
        "Claude Opus 4.8 answered in place of this model for a part of the review.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^The pull request was changed since/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Look at the change" })).toBeNull();
    expect(screen.getByText("The rest was too much to read.").parentElement!.textContent).toMatch(
      /^62% of the change/,
    );
    expect(said(section("What it did not read").getByRole("listitem"))).toBe("src/z.tsToo large");
  });

  it.each([
    [
      { status: "waiting", reason: "provider", attempts: 2 } as const,
      /Tries again in.*The provider of the model did not answer on the last try\./,
    ],
    [{ status: "failed", reason: "judge" } as const, /Failed.*The judge gave no usable grades\./],
    [
      { status: "done", reason: "time" } as const,
      /No result.*It ran out of time\.A review has 20 minutes\. It counts as if it had found nothing\./,
    ],
  ])("says why there is no result: %o", async (state, text) => {
    show(
      trialDetail({
        ...state,
        findings: [],
        found: [],
        overview: null,
        read: [],
        dueAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
      }),
    );
    const label = await screen.findByText("State", { selector: "dt" });
    expect(said(label.closest("section, div.border, dl")!.parentElement!)).toMatch(text);
    expect(screen.queryByRole("heading", { name: /^(What it said|It said nothing)$/ })).toBeNull();
  });

  it("may have found nothing, which is right where there is no bug", async () => {
    show(trialDetail({ findings: [], found: [], planted: [], refuted: 0 }));
    expect(await screen.findByRole("heading", { name: "It said nothing" })).toBeTruthy();
    expect(screen.getByText(/which is right: there is no bug in it\.$/)).toBeTruthy();
    expect(screen.getByText("There are none")).toBeTruthy();
  });

  it("of a judge shows each finding with the grade that was known", async () => {
    show(
      trialDetail({
        kind: "judges",
        judgeModel: null,
        effort: null,
        repeat: 1,
        overview: null,
        read: [],
        findings: [
          trialFinding({ known: { bug: "twice", because: null } }),
          trialFinding({ id: "f2", known: { bug: null, because: "It starts at 0." } }),
        ],
      }),
    );
    const list = (await screen.findByRole("heading", { name: "What it graded" })).closest(
      "section",
    )!;
    const findings = within(list).getAllByRole("listitem").map(said);
    expect(findings[0]).toContain("What is known: it reports The tax counts twice");
    expect(findings[1]).toContain("What is known: it is wrong. It starts at 0.");
    // The known grade is not up for discussion.
    expect(within(list).queryByRole("button", { name: /grade/i })).toBeNull();
  });

  it("can be graded by a person, whose word counts", async () => {
    let detail = trialDetail();
    const { user, asked } = show(undefined, {
      "/evaluations/trials/t1": () => detail,
      "POST /evaluations/findings/f2": () => {
        detail = trialDetail({
          findings: [
            trialFinding(),
            trialFinding({
              id: "f2",
              title: "The name is wrong",
              verdict: "found",
              bugs: ["late"],
              judged: { verdict: "false", bugs: [], because: "It is the name that all use." },
              ruling: { by: "Ada", at: ago(1.5 * MINUTE), because: "It names it." },
            }),
          ],
        });
        return {};
      },
    });
    await screen.findByRole("heading", { name: "What it said" });
    await user.click(screen.getAllByRole("button", { name: "Correct the grade" })[1]!);
    // It begins with what counts now.
    expect(screen.getByRole("radio", { name: /^It is wrong\./ })).toHaveProperty("checked", true);
    await user.click(screen.getByRole("radio", { name: /^It reports a planted bug\./ }));
    expect(button("Save")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("checkbox", { name: "It comes late" }));
    await user.type(screen.getByRole("textbox", { name: /^Why/ }), "It names it.");
    await user.click(button("Save"));
    expect(await screen.findByText("Ada graded it", { exact: false })).toBeTruthy();
    expect(asked("/evaluations/findings/f2").map(({ body }) => body)).toEqual([
      { verdict: "found", bugs: ["late"], because: "It names it." },
    ]);
    const mine = section("What it said").getAllByRole("listitem").map(said).at(-1);
    expect(mine).toMatch(/Ada graded it 1 min ago: Planted bug \(It comes late\)\. It names it\./);
    expect(mine).toContain("The judge said “false alarm”: It is the name that all use.");
    // The judge's word counts again if the person takes theirs back.
    await user.click(button("Go by the judge again"));
    await waitFor(() =>
      expect(asked("/evaluations/findings/f2").at(-1)!.body).toEqual({
        verdict: null,
        bugs: [],
        because: "",
      }),
    );
  });

  it("keeps what somebody wrote if it cannot be saved", async () => {
    const { user } = show(trialDetail({ findings: [trialFinding({ verdict: "unclear" })] }), {
      "POST /evaluations/findings/f1": new Failure(409, { message: "The bug is gone." }),
    });
    await user.click(await screen.findByRole("button", { name: "Grade it" }));
    expect(screen.getAllByRole("radio").filter((one) => (one as HTMLInputElement).checked)).toEqual(
      [],
    );
    await user.click(screen.getByRole("radio", { name: /^It is right about something else/ }));
    await user.click(button("Save"));
    expect(await screen.findByText("The bug is gone.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^It is right/ })).toHaveProperty("checked", true);
    await user.click(button("Cancel"));
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
