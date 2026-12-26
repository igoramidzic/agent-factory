import { expect, it } from "vitest";
import { confirmedOutcome, confirmedText, type PluginAction } from "../src";

const reply = (author: string | null): PluginAction["write"] => ({
  ...{ action: "reply", repoId: crypto.randomUUID(), number: 42, thread: "7", body: "No." },
  to: { author, body: "Why?", url: null },
});

it.each<[string, PluginAction["write"]]>([
  ["Send the reply to sam.", reply("sam")],
  ["Send the reply.", reply(null)],
  ["Add the comment to APP-1.", { action: "comment", issue: "APP-1", body: "Done" }],
  [
    "Move APP-1 to In review.",
    { action: "transition", issue: "APP-1", transitionId: "6", transitionName: "In review" },
  ],
  [
    "Create the issue in APP.",
    { action: "create", project: "APP", issueType: "Bug", summary: "Crash" },
  ],
  ["Update APP-1.", { action: "update", issue: "APP-1", summary: "Crash" }],
])("says what the button did: %s", (text, write) => {
  expect(confirmedText({ write })).toBe(text);
});

it("tells the agent whether it arrived, and where", () => {
  const action = (changes: Partial<Record<keyof PluginAction, unknown>>) =>
    ({
      ...{ plugin: "github", id: crypto.randomUUID(), site: "https://github.com" },
      ...{ status: "completed", result: null, write: reply("sam") },
      ...changes,
    }) as PluginAction;
  const url = "https://github.com/a/b/pull/42#8";
  const sent = confirmedOutcome(action({ result: { url } })).split("\n");
  expect(sent[0]).toContain("The user did not type this.");
  expect(sent.slice(1)).toEqual([
    `The app sent your draft to GitHub, exactly as drafted, and it was accepted: ${url}`,
    'The draft: "No."',
  ]);
  expect(confirmedOutcome(action({}))).toContain("and it was accepted.\nThe draft:");
  expect(confirmedOutcome(action({ status: "rejected" }))).toContain("GitHub refused it");
  expect(confirmedOutcome(action({ status: "uncertain" }))).toContain("not certain");
  const long = { ...reply("sam"), body: "x".repeat(500) };
  expect(confirmedOutcome(action({ write: long })).length).toBeLessThan(500);
  const move = { action: "transition", issue: "A-1", transitionId: "6", transitionName: "Done" };
  expect(confirmedOutcome(action({ plugin: "jira", site: "demo", write: move }))).toMatch(
    /to the Jira demo board, .* it was accepted\.$/,
  );
});
