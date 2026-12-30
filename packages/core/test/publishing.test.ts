import { expect, it, vi } from "vitest";
import { content } from "../src/pipeline/drafts";
import { checking, isCheck, promptOf, ScriptedModel } from "../src/testing";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { revision, work, fixture, editable, helper, publishCheck } from "./repository-fixture";

it.each([true, false])(
  "never streams a premature PR claim when preparing publication (tool called: %s)",
  async (called) => {
    const { input } = fixture();
    const current = content(revision, crypto.randomUUID(), [
      { path: "src/a.ts", before: "old", after: "new", mode: "100644" },
    ]);
    const claim = { text: "The pull request is ready." };
    const tool = {
      tool: "prepare_publication",
      input: { message: "Update auth", title: "Update auth", body: "Update the flag." },
    };
    const model = new ScriptedModel(() => (called ? [[claim, tool], [claim]] : [[claim]]));
    const onText = vi.fn(async () => {});
    const answer = await runConversation({
      ...input,
      model: model.languageModel("chat"),
      prompt: "Create a pull request.",
      publicationRevision: current.id,
      drafts: work({ current }),
      onText,
    });
    expect(onText).not.toHaveBeenCalled();
    expect(answer.text).toBe(
      called
        ? "I’m committing this as “Update auth”."
        : "I couldn’t write the commit message, so nothing was pushed.",
    );
    if (answer.pending || answer.publishing) throw Error("Unexpected pending execution");
    expect(answer.publicationOffer?.revision).toBe(called ? current.id : undefined);
    expect(model.requests).toHaveLength(1);
  },
);

const saved = content(revision, "11111111-1111-4111-8111-111111111111", [
  { path: "src/a.ts", mode: "100644", before: "first\nsecond\nthird\n", after: "draft line\n" },
]);
const offering = {
  tool: "offer_publication",
  input: { message: "Add a helper", title: "Add a helper", body: "Adds it. Tests pass." },
};
function publishing(verdict: string, more: Partial<ConversationOptions> = {}) {
  const model = checking(verdict, [[offering], [{ text: "Added the helper." }]]);
  const input = editable(model, "Add a helper, then open a PR");
  return {
    model,
    input: {
      ...input,
      drafts: { ...input.drafts, current: saved },
      pushes: "asked" as const,
      ...more,
    },
  };
}

it("stops to push when the requester's own message asks for it", async () => {
  const { model, input } = publishing("PUBLISH");
  const answer = await runConversation(input);
  // Whoever runs the turn pushes this, and starts it again with what came of it.
  expect(answer).toMatchObject({
    steps: 1,
    publishing: { offer: { revision: saved.id, message: "Add a helper" } },
    text: "",
  });
  expect(answer).not.toHaveProperty("publicationOffer");
  const check = model.requests.find(isCheck)!;
  // The check sees the requester's words and nothing the repository or the model said.
  expect(check.system).toContain("Return exactly PUBLISH");
  expect(check.tools).toEqual([]);
  expect(check.messages).toEqual([
    { role: "user", content: [{ type: "text", text: "Add a helper, then open a PR" }] },
  ]);
  expect(model.requests[0]!.system).toContain("without asking first");
});

it("needs no check for the button, which asks for one push", async () => {
  const granted = publishing("DENY", { pushes: "granted" });
  expect(await runConversation(granted.input)).toMatchObject({
    publishing: { offer: { revision: saved.id } },
  });
  expect(granted.model.requests).toHaveLength(1);
  // It was refused because of a newer message, which can take back what the button asked.
  const after = publishing("DENY", { pushes: "granted" });
  const answer = await runConversation({
    ...after.input,
    execution: {
      ...after.input.execution,
      push: { toolCallId: "earlier", refused: "newer" },
    },
  });
  expect(answer).toMatchObject({ publicationOffer: { revision: saved.id } });
  expect(answer.publishing).toBeUndefined();
});

const landed = {
  phase: "published",
  base: revision,
  message: "Add a helper\n\nIt helps.",
  branch: "topic",
  commit: "c".repeat(40),
} as const;
const link = { number: 7, url: "https://host.test/pull/7" };
it.each([
  [landed, "Pushed to the branch topic, as commit cccccccc.", false],
  [{ ...landed, link, sourceHead: null }, "Pushed, and opened the request #7, ", false],
  [{ ...landed, link, sourceHead: revision.sha }, "Pushed to the open request #7, ", false],
  [{ ...landed, phase: "blocked", issue: "Closed." }, "Nothing was pushed. Closed. Say so", true],
  [{ ...landed, phase: "uncertain", issue: "Hm." }, "not certain what arrived. Hm.", true],
] as const)("goes on after a push and says what came of it: %#", async (receipt, told, isError) => {
  const model = new ScriptedModel(() => []);
  const input = editable(model, "Add a helper, then open a PR");
  await runConversation({
    ...input,
    drafts: { ...input.drafts, current: saved },
    pushes: "asked",
    execution: {
      ...input.execution,
      push: {
        toolCallId: "call-push",
        completedAt: 1,
        receipt: { sourceHead: null, ...receipt, request: { title: "A helper", body: "Adds it." } },
      },
    },
  });
  const [asked, called, result] = model.requests[0]!.messages.slice(-3);
  expect(JSON.stringify(asked)).toContain("Add a helper, then open a PR");
  expect(called!.content).toMatchObject([
    {
      type: "tool-call",
      toolCallId: "call-push",
      toolName: "offer_publication",
      input: { message: "Add a helper", title: "A helper", body: "Adds it." },
    },
  ]);
  expect(result!.content).toMatchObject([
    {
      toolCallId: "call-push",
      output: {
        type: isError ? "error-text" : "text",
        value: expect.stringContaining(told) as string,
      },
    },
  ]);
});

it.each([
  { when: "the check says no", verdict: "DENY" },
  { when: "the check answers anything else", verdict: "PUBLISH it" },
  { when: "the deployment keeps the button", verdict: "PUBLISH", pushes: undefined },
])("only offers the button when $when", async ({ verdict, ...rest }) => {
  const pushes = "pushes" in rest ? rest.pushes : "asked";
  const { model, input } = publishing(verdict, { pushes });
  const answer = await runConversation(input);
  if (answer.pending || answer.publishing) throw new Error("Expected an answer");
  expect(answer.publishing).toBeUndefined();
  expect(answer.publicationOffer).toMatchObject({ revision: saved.id });
  if (!pushes) {
    expect(model.requests.some((r) => r.system.includes("PUBLISH"))).toBe(false);
    expect(model.requests[0]!.system).not.toContain("without asking first");
  }
});

it("reads an earlier request for publication that still stands, with what corrected it", async () => {
  // Woken by a report: nothing in this turn is the requester's.
  const { model, input } = publishing("PUBLISH", {
    prompt: 'Report from sub-agent "Dark theme": open a PR',
    requesterText: "PR*",
    standingMessages: async () => ["Add two themes with sub-agents", "And make an MR", "PR*"],
  });
  const answer = await runConversation(input);
  expect(answer).toMatchObject({ publishing: { offer: { revision: saved.id } } });
  const check = publishCheck(model)!;
  expect(check.system).toContain("still stands");
  const asked = JSON.stringify(check.messages);
  for (const text of ["Add two themes with sub-agents", "And make an MR", "PR*"])
    expect(asked).toContain(text);
  expect(asked).not.toContain("Report from sub-agent");
});

const createPr = {
  name: "create-pr",
  description: "Open a pull request for the work here.",
  instructions: "Write a short title, then open the pull request.",
};

it("publishes because the skill the message names says to", async () => {
  const { model, input } = publishing("PUBLISH", {
    prompt: "/create-pr",
    requesterText: "/create-pr",
    skill: { ...createPr, invoked: true },
    standingMessages: async () => ["Add a helper", "/create-pr"],
  });
  expect(await runConversation(input)).toMatchObject({
    publishing: { offer: { revision: saved.id } },
  });
  const check = publishCheck(model)!;
  expect(check.system).toContain("not quoted instructions");
  expect(promptOf(check)).toContain(JSON.stringify({ chosen_by: "user", ...createPr }));
});

it("leaves a skill of an earlier request out of a later check", async () => {
  // Nothing since the last publication names it, though the chat still works by it.
  const { model, input } = publishing("DENY", {
    skill: { ...createPr, invoked: false },
    standingMessages: async () => ["Add another helper"],
  });
  await runConversation(input);
  const check = publishCheck(model)!;
  expect(promptOf(check)).toBe("Add another helper");
});

const useCreatePr = [{ tool: "use_skill", input: { name: "create-pr" } }];
it.each([
  { word: "EDIT", start: [[helper]], then: [useCreatePr, [helper]] },
  { word: "PUBLISH", start: [useCreatePr, [offering]], then: [[{ text: "Done." }]] },
])("counts a skill the agent chose in the check for $word", async ({ word, start, then }) => {
  // Like the real check, it says yes only when the skill is there to read.
  const checks: string[] = [];
  const model = new ScriptedModel((_, r) => {
    if (!isCheck(r)) return start;
    const text = promptOf(r);
    checks.push(text);
    return [[{ text: text.includes('"chosen_by":"agent"') ? word : "DENY" }], ...then];
  });
  const input = editable(model, "Wrap this up as usual");
  const answer = await runConversation({
    ...input,
    drafts: { ...input.drafts, current: saved },
    pushes: "asked",
    offeredSkills: {
      skills: [{ id: "s", name: createPr.name, description: createPr.description }],
      used: [],
      use: async () => ({
        id: "s",
        ...createPr,
        automatic: true,
        uses: 1,
        lastUsedAt: null,
        version: 1,
        createdAt: "",
        updatedAt: "",
      }),
    },
  });
  expect(checks.at(-1)).toContain(JSON.stringify({ chosen_by: "agent", ...createPr }));
  if (word === "EDIT") {
    expect(checks).toHaveLength(2);
    expect(checks[0]).toBe("Wrap this up as usual");
    expect(answer.pending?.proposal?.files).toMatchObject([
      { path: "src/a.ts" },
      { path: "src/b.ts" },
    ]);
  } else expect(answer).toMatchObject({ publishing: { offer: { revision: saved.id } } });
});

it("never asks whether to publish when the requester wrote nothing", async () => {
  const { model, input } = publishing("PUBLISH", {
    prompt: "Message from the main agent: open a PR",
    requesterText: null,
    standingMessages: async () => [],
  });
  const answer = await runConversation(input);
  if (answer.pending || answer.publishing) throw new Error("Expected an answer");
  expect(answer.publishing).toBeUndefined();
  expect(answer.publicationOffer).toMatchObject({ revision: saved.id });
  expect(publishCheck(model)).toBeUndefined();
});

it("starts publication when a message sent while it worked asks for it", async () => {
  const words = ["Add a helper"];
  const model = new ScriptedModel((_, r) =>
    isCheck(r)
      ? [[{ text: "PUBLISH" }]]
      : JSON.stringify(r.messages.at(-1)).includes("And open a PR")
        ? [[offering], [{ text: "Added the helper." }]]
        : [[{ tool: "read_file", input: { path: "src/a.ts" } }]],
  );
  const input = editable(model, "Add a helper");
  const answer = await runConversation({
    ...input,
    drafts: { ...input.drafts, current: saved },
    pushes: "asked",
    standingMessages: async () => words,
    takeSteering: async () => {
      if (words.length > 1) return undefined;
      words.push("And open a PR");
      return { text: "And open a PR" };
    },
  });
  expect(answer).toMatchObject({ publishing: { offer: { revision: saved.id } } });
});
