import { expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { content } from "../src/pipeline/drafts";
import { ScriptedModel } from "../src/testing";
import { fixture, revision, work } from "./repository-fixture";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The tools one turn sends to the provider, by whether they ask for strict output. */
async function sent(more: Partial<ConversationOptions>) {
  const scripted = new ScriptedModel(() => [[{ text: "Done." }]]).languageModel(
    "chat",
  ) as MockLanguageModelV4;
  const strict: string[] = [];
  const loose: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      for (const tool of options.tools ?? [])
        if (tool.type === "function") (tool.strict ? strict : loose).push(tool.name);
      return scripted.doStream(options);
    },
  });
  await runConversation({
    ...fixture({ "src/a.ts": "first\n" }).input,
    prompt: "Combine their work",
    model,
    execution: { turn: 2, enabled: true, receipts: [] },
    web: async () => "",
    discovery: {
      search: async () => ({ repositories: [], more: false }),
      access: () => {
        throw new Error("Not used");
      },
    },
    subagents: {
      agents: [{ taskId: id(1), name: "Rose theme", ordinal: 0, status: "done" }],
      max: 4,
      models: [],
      start: async () => ({ refused: "total" }),
      message: async () => ({ refused: "unknown" }),
      changes: async () => ({ repositories: [], granted: true }),
    },
    ...more,
  });
  return { strict: strict.sort(), loose };
}

// Providers compile strict schemas into one grammar and refuse the request when it is too large.
it("asks for strict output only from tools that act, however many can read", async () => {
  const draft = content(revision, id(9), [
    { path: "src/a.ts", before: "first\n", after: "second\n", mode: "100644" },
  ]);
  const drafts = work({ publishable: true, current: draft });
  const acting = [
    "combine_changes",
    "edit_files",
    "message_agent",
    "offer_publication",
    "run_command",
    "spawn_agent",
  ];
  const combined = await sent({ drafts });
  expect(combined.strict).toEqual(acting);
  expect(combined.loose).toEqual(expect.arrayContaining(["read_diff", "read_file", "web_fetch"]));
  const jira = await sent({
    drafts,
    jira: { used: false, client: async () => [], propose: async () => {} },
  });
  expect(jira.strict).toEqual(acting);
  expect(jira.loose).toContain("jira_search");
});
