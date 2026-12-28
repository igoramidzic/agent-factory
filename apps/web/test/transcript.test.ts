import { expect, it } from "vitest";
import type { TimelineItem } from "../src/lib/timeline";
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
    {
      kind: "publication",
      seq: 9,
      at,
      startedAt: at,
      receipt: {
        id: "p1",
        actor: "me",
        revision: "r1",
        phase: "published",
        operation: "commit",
        branch: "topic",
        target: "main",
        repository: "app",
        pushed: true,
      },
    },
    { kind: "user", seq: 10, at, text: "Send the reply.", steer: false, automatic: false },
  ];
  expect(chatMarkdown({ title: "Export ledger", prompt: "Export it " }, items)).toBe(
    [
      "# Export ledger",
      "**You:** Export it",
      "Which format?",
      "**You:** CSV",
      "**Reviewer:** Looks right.",
      "Branch: `export-csv`",
      "Exported as CSV.",
      "**You:** Send the reply.",
    ].join("\n\n") + "\n",
  );
});

it("says that files were sent where a message had no words", () => {
  const items: TimelineItem[] = [
    { kind: "user", seq: 1, at, text: "", steer: false, automatic: false },
  ];
  expect(chatMarkdown({ title: "brief.md", prompt: "" }, items)).toBe(
    "# brief.md\n\n**You:** Sent files\n\n**You:** Sent files\n",
  );
});

it("puts what agents wrote to each other under their names, never the person's", () => {
  const from = { taskId: "a", name: "Session map", ordinal: 0 };
  const parent: TimelineItem[] = [
    { kind: "agents", seq: 1, at, agents: [{ seq: 1, name: "Session map", agent: from }] },
    { kind: "message", seq: 2, at, role: "author", text: "One is on it." },
    {
      kind: "agentMessage",
      seq: 3,
      at,
      from,
      text: "Sessions last 30 days. ",
      report: { outcome: "completed", turn: 1 },
    },
    { kind: "agentMessage", seq: 4, at, from, text: "Which branch?", report: undefined },
    { kind: "user", seq: 5, at, text: "main", steer: false, automatic: false },
  ];
  const task = { title: "Sign-in", prompt: "How does sign-in work?" };
  expect(chatMarkdown(task, parent)).toBe(
    [
      "# Sign-in",
      "**You:** How does sign-in work?",
      "One is on it.",
      "**Session map (sub-agent):** Sessions last 30 days.",
      "**Session map (sub-agent):** Which branch?",
      "**You:** main",
    ].join("\n\n") + "\n",
  );

  // In the sub-agent's own chat, its brief and later word come from the chat that started it.
  const agent = { parentId: "p", name: "Session map", ordinal: 0 };
  const child: TimelineItem[] = [
    {
      kind: "user",
      seq: 1,
      at,
      text: "Also refresh.",
      steer: true,
      automatic: false,
      fromParent: true,
    },
    { kind: "message", seq: 2, at, role: "author", text: "Sessions last 30 days." },
    { kind: "user", seq: 3, at, text: "Thanks", steer: false, automatic: false },
  ];
  expect(
    chatMarkdown({ ...task, title: "Session map", prompt: "Map sessions.", agent }, child),
  ).toBe(
    [
      "# Session map",
      "**Main chat:** Map sessions.",
      "**Main chat:** Also refresh.",
      "Sessions last 30 days.",
      "**You:** Thanks",
    ].join("\n\n") + "\n",
  );
});

it("says what a suggested chat was about, under the names of those who wrote it", () => {
  const url = "https://example.com/pull/4#1";
  const suggestion = {
    reason: "Sizes just under 1 MB show as KB.",
    sources: [
      {
        kind: "comment" as const,
        author: "sam",
        body: "Wrong unit.\n\nAdd a test.",
        file: "src/format.ts",
        line: 52,
        url,
      },
      { kind: "comment" as const, author: null, body: "" },
      { kind: "check" as const, name: "test" },
    ],
  };
  const task = { title: "T", prompt: "Address them.", suggestion };
  expect(chatMarkdown(task, [])).toBe(
    [
      "# T",
      "**You:** Address them.",
      "**Suggestion:** Sizes just under 1 MB show as KB.",
      `> [sam on format.ts:52](${url})\n>\n> Wrong unit.\n>\n> Add a test.`,
      "> A deleted account commented",
      "> Failed check: test",
    ].join("\n\n") + "\n",
  );
});

it("writes a plan as the agent's answer, not that one is ready", () => {
  const plan = { title: "Reject empty emails", text: "1. Check the address", turn: 1 };
  const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 };
  const items: TimelineItem[] = [
    {
      kind: "message",
      seq: 1,
      at,
      role: "author",
      text: "The plan is ready.",
      completion: { seq: 2, at, usage, plan } as never,
    },
    { kind: "user", seq: 3, at, text: "Go ahead.", steer: false, automatic: false },
  ];
  const written = chatMarkdown({ title: "Emails", prompt: "Plan it" }, items);
  expect(written).toContain("# Reject empty emails\n\n1. Check the address\n\n**You:** Go ahead.");
  expect(written).not.toContain("The plan is ready.");
});
