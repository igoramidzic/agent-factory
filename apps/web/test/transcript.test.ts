import { expect, it } from "vitest";
import type { TimelineItem } from "../src/lib/activity";
import { chatMarkdown } from "../src/lib/transcript";

const at = "2026-12-20T10:00:00.000Z";

it("writes a chat as Markdown: what was asked and said, without how it was worked out", () => {
  const items: TimelineItem[] = [
    { kind: "step", seq: 1, at, step: "implement", detail: undefined },
    { kind: "tool", seq: 2, at, role: "author", name: "bash", summary: "ls", result: undefined },
    { kind: "message", seq: 3, at, role: "author", text: "Which format?\n" },
    { kind: "user", seq: 4, at, text: "CSV", steer: false, automatic: false },
    { kind: "user", seq: 5, at, text: "nudge", steer: false, automatic: true },
    { kind: "message", seq: 6, at, role: "reviewer", text: "Looks right." },
    { kind: "branch", seq: 7, at, updated: false, branch: "export-csv", url: undefined },
    { kind: "outcome", seq: 8, at, outcome: "completed", text: "Exported as CSV." },
  ];
  expect(
    chatMarkdown(
      { title: "Export ledger", prompt: "Export it ", mine: true, requester: null },
      items,
    ),
  ).toBe(
    [
      "# Export ledger",
      "**You:** Export it",
      "Which format?",
      "**You:** CSV",
      "**Reviewer:** Looks right.",
      "Branch: `export-csv`",
      "Exported as CSV.",
    ].join("\n\n") + "\n",
  );
});

it("names the requester of someone else's chat", () => {
  const task = { title: "T", prompt: "P", mine: false, requester: { displayName: "Ada" } };
  expect(chatMarkdown(task, [])).toBe("# T\n\n**Ada:** P\n");
});
