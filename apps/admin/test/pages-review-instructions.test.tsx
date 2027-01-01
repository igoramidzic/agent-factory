// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HAIKU, evaluationRef, instructionsDetail, instructionsVersion } from "./review-answers";
import { said, section, where } from "./open";
import { visit, button } from "./review-pages";

describe("the instructions", () => {
  const at = "/reviews/evaluations/instructions";

  it("are listed by version, with what changed and which evaluations tried them", async () => {
    const tried = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        evaluationRef({ id: `e${index}`, name: `Run ${index}` }),
      );
    const { user } = visit(at, {
      "/evaluations/instructions": [
        instructionsVersion({ version: "r3" }),
        instructionsVersion({
          version: "r2",
          inUse: false,
          evaluations: tried(5),
          changes: [
            { kind: "tool", name: "find", change: "removed", lines: { added: 0, removed: 9 } },
            { kind: "limit", name: "Limits", change: "changed", lines: { added: 1, removed: 1 } },
          ],
        }),
        instructionsVersion({
          version: "j1",
          for: "judge",
          changes: null,
          evaluations: [
            evaluationRef(),
            evaluationRef({ id: "j", name: "", kind: "judges", ...HAIKU, effort: null }),
          ],
        }),
        instructionsVersion({ version: "r1", inUse: false, changes: null }),
        instructionsVersion({ version: "r0", inUse: false, lost: true, changes: null }),
      ],
    });
    await screen.findByRole("link", { name: "28 Dec 2026 (2)" });
    const rows = () => screen.getAllByRole("row").slice(1).map(said);
    expect(rows()[0]).toBe(
      "28 Dec 2026 (2), in use nowr3Prompt Finding problemsTool search, newNot tried yet",
    );
    expect(rows()[1]).toBe("28 Dec 2026r2Tool find, goneLimitsRun 0Run 1Run 2and 2 more");
    expect(rows()[2]).toContain("The text of the one before was not kept");
    expect(rows()[3]).toBe("18 Dec 2026r0Its text was not keptNone");
    await user.click(button("Judge"));
    expect(where()).toBe(`${at}?for=judge`);
    // It graded for a reviewer, and was tried as a judge itself.
    expect(rows()).toEqual([
      "20 Dec 2026, in use nowj1The first oneA first lookClaude Haiku 5.5Judge",
    ]);
  });

  it("can be compared with any other version, word for word", async () => {
    const { user, asked } = visit(`${at}/r2`, {
      "/evaluations/instructions/r2": instructionsDetail({ evaluations: [evaluationRef()] }),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Reviewer, 28 Dec 2026" }),
    ).toBeTruthy();
    expect(document.title).toBe("Instructions of 28 Dec 2026 · Agent Factory admin");
    expect(section("Evaluations with it").getByRole("link", { name: "A first look" })).toBeTruthy();
    const changes = section("What is different");
    const prompt = changes.getByRole("button", { name: /Finding problems/ });
    expect(said(prompt)).toBe("Prompt Finding problems+1 −1");
    expect(said(changes.getByRole("button", { name: /search/ }))).toBe("Tool searchnew, +1 ");
    // Only the words that are not the same are marked.
    expect(changes.getAllByText(/./, { selector: "mark" }).map(said)).toEqual([
      "problems",
      "defects",
    ]);
    expect(said(prompt.nextElementSibling!)).toBe(
      "…Read all of it.−Gone: Look for problems.+New: Look for defects.",
    );
    await user.click(prompt);
    expect(screen.queryByText("defects")).toBeNull();

    const all = section("All of it");
    expect(all.getAllByRole("button").map(said)).toEqual([
      "Prompt Finding problems",
      "Tool search",
      "Limits",
    ]);
    await user.click(all.getByRole("button", { name: "Limits" }));
    expect(all.getByText("Steps of each run: 48")).toBeTruthy();

    await user.click(changes.getByRole("combobox", { name: "Compared with" }));
    // A later one is as good as an earlier one.
    await user.click(await screen.findByRole("option", { name: /^28 Dec 2026 \(2\)/ }));
    expect(where()).toBe(`${at}/r2?against=r3`);
    await waitFor(() =>
      expect(asked("/evaluations/instructions/r2").at(-1)!.query).toEqual({ against: "r3" }),
    );
  });

  it.each([
    [{ against: null }, "No version before it was kept. Choose another one to compare it with."],
    [{ against: null, others: [] }, "There is no other version whose text was kept."],
    [{ against: { ...instructionsDetail().against!, changes: [] } }, "Nothing. Both say the same."],
    [
      { lost: true, parts: [], against: null, others: [], inUse: false },
      "Only the ID of this version is known. It is from before auto review kept the text.",
    ],
  ])("say why there is nothing to compare: %#", async (more, text) => {
    visit(`${at}/r2`, { "/evaluations/instructions/r2": instructionsDetail(more) });
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
