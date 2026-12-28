import { expect, it, vi } from "vitest";
import {
  conversationEventSchema,
  conversationLimits,
  planLimits,
  planMarkdown,
  type RepositoryToolActivity,
} from "../src/api-contract";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { PLAN_READY, planTool } from "../src/agent/plan";
import { awaitsApproval, initialState, parseState, plansOnly } from "../src/pipeline/state";
import { ScriptedModel } from "../src/testing";

const at = { provider: "github" as const, ref: "main", sha: "a".repeat(40) };
const plan = { title: "Reject empty emails", text: "Check the address in `a.ts` first." };
const present = (text = plan.text, title = plan.title) => ({
  tool: planTool,
  input: { title, plan: text },
});
const read = { tool: "read_file", input: { path: "a.ts" } };
const edit = {
  tool: "edit_files",
  input: { edits: [{ action: "create", path: "b.ts", old_text: null, new_text: "export {};\n" }] },
};

/** A chat that could change everything a chat can change. */
function chat(more: Partial<ConversationOptions> = {}) {
  const events: RepositoryToolActivity[] = [];
  const saved = {
    document: vi.fn(),
    memory: vi.fn(async () => ({ remembered: [], forgotten: [], list: [] })),
    checklist: vi.fn(async () => {}),
    jira: vi.fn(async () => {}),
    proposal: vi.fn(),
    reply: vi.fn(async () => {}),
    skill: vi.fn(),
  };
  const snapshot = {
    revision: at,
    tree: async () => ({
      entries: [{ path: "a.ts", id: "1".repeat(40), mode: "100644" }],
      truncated: false,
    }),
    blob: async () => Buffer.from("first\n"),
  };
  const repository = {
    open: async () => snapshot,
    authorize: async () => {},
    resolve: async (ref: string) => ({ ...at, ref }),
  };
  const input = {
    history: null,
    prompt: "Reject empty emails",
    signal: new AbortController().signal,
    onText: async () => {},
    onActivity: async (event: RepositoryToolActivity) => void events.push(event),
    intent: "edit",
    planning: true,
    repository,
    execution: { turn: 1, enabled: true, receipts: [] },
    drafts: { editable: true, recovery: false, diff: async () => [] },
    checklist: { save: saved.checklist },
    memories: { list: [], change: saved.memory },
    documents: {
      list: [
        { id: crypto.randomUUID(), name: "brief.md", title: "Brief", version: 1, characters: 9 },
      ],
      save: saved.document,
      read: async () => null,
    },
    jira: { used: false, client: {}, propose: saved.jira },
    skillWriter: { skills: [], read: async () => null, propose: saved.skill },
    proposals: { list: [], carryOut: saved.proposal },
    ...more,
  } as unknown as Omit<ConversationOptions, "model">;
  return {
    events,
    saved,
    run: (model: ScriptedModel, options: Partial<ConversationOptions> = {}) =>
      runConversation({ ...input, ...options, model: model.languageModel("chat") }),
  };
}
type Answer = Awaited<ReturnType<typeof runConversation>>;
const planOf = (answer: Answer) => ("plan" in answer ? answer.plan : undefined);
const script = (...turns: unknown[][]) => new ScriptedModel(() => turns as never);
const tools = (model: ScriptedModel, request = 0) =>
  model.requests[request]!.tools.map(({ name }) => name);
const CHANGES = [
  "edit_files",
  "run_command",
  "write_document",
  "edit_document",
  "update_checklist",
  "update_memory",
  "jira_propose_comment",
  "propose_skill",
];

it("gives a turn in plan mode the tools to look around, and none that change anything", async () => {
  const usual = script([{ text: "Hello" }]);
  await chat({ planning: false }).run(usual);
  expect(tools(usual)).toEqual(expect.arrayContaining(CHANGES));
  expect(tools(usual)).not.toContain(planTool);

  const planning = script([{ text: "Hello" }]);
  await chat().run(planning);
  const offered = tools(planning);
  expect(offered.filter((name) => CHANGES.includes(name))).toEqual([]);
  expect(offered).toEqual(
    expect.arrayContaining([planTool, "read_file", "search_code", "read_document"]),
  );
});

it("ends the turn with the plan, which is no part of what was said", async () => {
  const { run, events, saved } = chat();
  const model = script([read], [present("# Reject empty emails\n\n" + plan.text)], [edit]);
  const answer = await run(model);
  // Nothing more is asked of the model once the plan is there.
  expect(model.requests).toHaveLength(2);
  expect(answer).toMatchObject({ text: PLAN_READY, plan });
  expect(answer.pending).toBeUndefined();
  expect(JSON.stringify(answer.messages)).not.toContain(plan.text);
  expect(events.filter(({ tool }) => tool === planTool)).toMatchObject([
    { phase: "started" },
    { phase: "finished", isError: false },
  ]);
  for (const change of Object.values(saved)) expect(change).not.toHaveBeenCalled();
});

it("refuses a call for a tool that plan mode took away", async () => {
  const { run } = chat();
  const model = script([edit], [present()]);
  const answer = await run(model);
  expect(answer.pending).toBeUndefined();
  expect(planOf(answer)).toEqual(plan);
});

it.each([
  ["it has no text", [present("  ")], "Send a title and the text"],
  ["it is only its title", [present("# Reject empty emails")], "Send a title and the text"],
  ["it is too long", [present("x".repeat(planLimits.text + 1))], "shorter"],
  ["its title is too long", [present("Go", "x".repeat(planLimits.title + 1))], "title is too long"],
  [
    "it holds a credential",
    [present("Use ghp_" + "a1B2".repeat(9) + " to sign in.")],
    "Never put credentials",
  ],
  ["it came beside another call", [read, present()], "alone"],
])("asks for the plan again when %s", async (_, first, said) => {
  const { run } = chat();
  const model = script(first, [present()]);
  const answer = await run(model);
  expect(JSON.stringify(model.requests[1]!.messages.at(-1))).toContain(said);
  expect(planOf(answer)).toEqual(plan);
});

it("answers in words where the message only asks something", async () => {
  const model = script([read], [{ text: "It checks nothing yet." }]);
  const answer = await chat().run(model);
  expect(answer.text).toBe("It checks nothing yet.");
  expect(planOf(answer)).toBeUndefined();
});

it("still lets the last step present the plan, and only that", async () => {
  const { run } = chat();
  // Every step reads something else, so that none is refused for repeating itself.
  const steps = Array.from({ length: conversationLimits.steps - 1 }, (_, index) => [
    { tool: "search_code", input: { query: "email" + index } },
  ]);
  const model = script(...steps, [present()]);
  const answer = await run(model);
  expect(tools(model, model.requests.length - 1)).toEqual([planTool]);
  expect(planOf(answer)).toEqual(plan);
});

it("carries out an approved plan without asking whether edits are wanted", async () => {
  const granted = {
    planning: false,
    prompt: "Go ahead and implement this plan.",
    plan: { ...plan, approved: "now" as const },
    editGranted: true,
  };
  const model = script([edit], [{ text: "Done." }]);
  const answer = await chat(granted).run(model);
  expect(answer.pending?.proposal?.files).toMatchObject([{ path: "b.ts" }]);
  // No other model call looked into the words of the message.
  expect(model.requests).toHaveLength(1);
  const told = JSON.stringify(model.requests[0]!.messages.at(-1));
  expect(told).toContain(plan.text);
  expect(told).toContain("The user approved this plan with their message");
});

it("tells a later turn of a plan without taking it for permission", async () => {
  const model = script([{ text: "Hello" }]);
  await chat({ planning: false, plan }).run(model);
  const told = JSON.stringify(model.requests[0]!.messages.at(-1));
  expect(told).toContain(plan.title);
  expect(told).toContain("It gives no permission by itself");
});

it("holds back neither a sub-agent nor a push that a button asked for", async () => {
  const sub = script([{ text: "Hello" }]);
  await chat({ parentAgent: { send: async () => true } }).run(sub);
  expect(tools(sub)).toContain("edit_files");
  expect(tools(sub)).not.toContain(planTool);

  const state = { ...initialState(), planning: true };
  expect(plansOnly(state)).toBe(true);
  expect(plansOnly({ ...state, publicationRevision: crypto.randomUUID() })).toBe(false);
  expect(plansOnly({ ...state, planning: false })).toBe(false);
});

it("waits for a decision only on the plan that the last turn ended with", () => {
  const state = { ...initialState(), planning: true, proposedPlan: { seq: 7, turn: 1 } };
  expect(awaitsApproval(state)).toBe(true);
  expect(awaitsApproval({ ...state, turn: 2 })).toBe(false);
  expect(awaitsApproval({ ...state, planning: false })).toBe(false);
  expect(awaitsApproval({ ...state, proposedPlan: { seq: 7, turn: 1, approved: 2 } })).toBe(false);
  // It survives being stored, beside the key that older builds own.
  expect(parseState(JSON.parse(JSON.stringify(state)))).toMatchObject({
    planning: true,
    proposedPlan: { seq: 7, turn: 1 },
  });
});

it("reads a plan from the event of the answer, as one Markdown document", () => {
  const parsed = conversationEventSchema.parse({
    seq: 7,
    taskId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    type: "task.completed",
    payload: {
      messageId: "answer-1",
      turn: 1,
      summary: PLAN_READY,
      plan,
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    },
  });
  expect(parsed.type === "task.completed" && parsed.payload.plan).toEqual(plan);
  expect(planMarkdown(plan)).toBe("# Reject empty emails\n\nCheck the address in `a.ts` first.");
});
