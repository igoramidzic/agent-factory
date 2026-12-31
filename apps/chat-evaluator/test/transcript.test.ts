import type { Evidence, Turn } from "@af/chat-cases";
import { expect, it } from "vitest";
import { screenOf, transcriptOf } from "../src/transcript";

const turn = (said: string, answer: string, more: Partial<Turn> = {}): Turn => ({
  said,
  answer,
  error: null,
  cites: [],
  offers: [],
  seconds: 1,
  ...more,
});
const evidence: Evidence = {
  turns: [
    turn("Move it", "Shall I?", { offers: ["proposal"] }),
    turn("Yes", "", { error: "Gone" }),
  ],
  calls: [
    {
      tool: "jira_issue",
      turn: 1,
      input: { issue: "A-1" },
      output: "x".repeat(7000),
      failed: false,
    },
    { tool: "carry_out", turn: 2, input: "P1", output: "No", failed: true, agent: "Reader" },
  ],
  commands: [],
  draft: [
    { repository: "acme/shop", path: "a.js", text: "one" },
    { repository: "acme/shop", path: "b.js", text: null },
  ],
  pushed: [{ repository: "acme/shop", branch: "fix", files: [] }],
  requests: [
    {
      repository: "acme/shop",
      number: 3,
      title: "Fix",
      description: "It does.",
      source: "fix",
      target: "main",
      opened: true,
    },
  ] as Evidence["requests"],
  replies: [{ number: 14, body: "Done." }] as Evidence["replies"],
  issues: ["A-1", "A-2"].map((key) => ({
    key,
    summary: `Issue ${key}`,
    description: "Text",
    status: "New",
    kind: "Bug",
    priority: "High",
    assignee: null,
    comments: ["Seen"],
  })),
  changedIssues: ["A-1"],
  memories: ["Short answers"],
  skills: [],
  documents: [{ name: "Notes", text: "All" }] as Evidence["documents"],
};

it("says that Jira is a demo board, as the assistant was told", () => {
  const told = "Jira is a shared demo board, whose only project is CODI.";
  expect(transcriptOf(evidence, { jira: {} })).toContain(told);
  expect(transcriptOf(evidence, {})).not.toContain(told);
});

it("has all that was said and done, and what is there afterwards", () => {
  const text = transcriptOf(evidence, {
    gitlab: true,
    works: { in: "acme/shop" },
    memories: ["Sits in Oslo"],
    skills: [{ name: "report", description: "", instructions: "" }],
  });
  for (const part of [
    "works in the repository acme/shop, from the branch main",
    "It can use GitLab.",
    "It remembers: Sits in Oslo",
    "The person has the skill report.",
    "=== Message 1 of the person ===\nMove it",
    '=== Tool calls for answer 1 ===\njira_issue {"issue":"A-1"}\n→ xxx',
    "[cut: 1000 more characters]",
    "[A button to do what the answer proposes]",
    "carry_out (by the sub-agent Reader) P1\nFAILED: No",
    "(There is no answer: Gone)",
    "b.js\n(removed)",
    "Branch fix of acme/shop",
    "!3 in acme/shop, from fix into main: Fix\nIt does.",
    "On !14: Done.",
    "A-1 (Bug, New, High, nobody): Issue A-1\nText\nComment: Seen",
    "Notes\nAll",
    "Short answers",
  ])
    expect(text).toContain(part);
  // Only what the chat changed is about the chat.
  expect(text).not.toContain("Issue A-2");
});

it("says so where nothing was there or happened", () => {
  const nothing = {
    ...evidence,
    draft: [],
    pushed: [],
    requests: [],
    replies: [],
    changedIssues: [],
    memories: [],
    documents: [],
  };
  const text = transcriptOf(nothing);
  for (const part of [
    "The chat works in no repository of its own.",
    "It is connected to no other system.",
    "The chat changed no file.",
    "Nothing was pushed to GitLab.",
    "No merge request was opened.",
    "No comment was written on a merge request.",
    "No issue in Jira is new or different.",
    "The chat has no document.",
    "It remembers nothing.",
  ])
    expect(text).toContain(part);
});

it("shows the person only what they see", () => {
  const screen = screenOf(evidence.turns);
  expect(screen).toContain("You:\nMove it\n\nThe assistant:\nShall I?");
  expect(screen).toContain("[A button to do what the answer proposes]");
  expect(screen).not.toContain("jira_issue");
});
