import type { ModelMessage } from "ai";
import { expect, it, vi } from "vitest";
import { keepChecklist, type ChecklistKeeper } from "../src/agent/checklist";
import {
  checklistLimits,
  commitShaSchema,
  conversationEventSchema,
  type Checklist,
  type ExecutionResult,
} from "../src/api-contract";
import {
  runConversation,
  turnMemories,
  type ConversationOptions,
  type TurnMemory,
} from "../src/agent/loop";
import type { ExecutionReceipt } from "../src/ports/execution";
import { ScriptedModel } from "../src/testing";

const sha = commitShaSchema.parse("a".repeat(40));
const revision = { provider: "github" as const, ref: "main", sha };
const steps = ["Find the bug", "Fix it", "Run the tests"];

/** A chat with one file in its repository, and what the requester was shown of its list. */
function chat(options: Partial<ConversationOptions> = {}, keeper: Partial<ChecklistKeeper> = {}) {
  const shown: Checklist[] = [];
  const input = {
    history: null,
    prompt: "Fix the bug in a.ts",
    onText: async () => {},
    signal: new AbortController().signal,
    checklist: {
      ...keeper,
      save: async (list: Checklist) => {
        shown.push(list);
      },
    },
    repository: {
      open: async () => ({
        revision,
        tree: async () => ({
          entries: [{ path: "a.ts", id: "1".repeat(40), mode: "100644" }],
          truncated: false,
        }),
        blob: async () => Buffer.from("first\nsecond\n"),
      }),
      authorize: async () => {},
      resolve: async (ref: string) => ({ ...revision, ref }),
    },
    ...options,
  };
  return {
    shown,
    run: (model: ScriptedModel, more: Partial<ConversationOptions> = {}) =>
      runConversation({ ...input, ...more, model: model.languageModel("chat") }),
  };
}
const list = (done: number, written: string[] | null = null, intro: string | null = null) => ({
  tool: "update_checklist",
  input: { intro, steps: written, done },
});
const read = { tool: "read_file", input: { path: "a.ts" } };
const script = (turns: unknown[][]) => new ScriptedModel(() => turns as never);
const tools = (model: ScriptedModel, request = 0) =>
  model.requests[request]!.tools.map(({ name }) => name);

it("shows the steps, moves through them beside other calls and checks off the last with the answer", async () => {
  const { shown, run } = chat();
  const model = script([
    [list(0, steps, "I'll fix the bug."), read],
    [list(1), read],
    [list(2), read],
    [{ text: "Fixed." }],
  ]);
  const answer = await run(model);
  expect(answer.text).toBe("Fixed.");
  const intro = "I'll fix the bug.";
  expect(shown).toEqual([0, 1, 2, 3].map((done) => ({ intro, steps, done })));
  // Reading went on in the same steps: the list cost no model call of its own.
  expect(model.requests).toHaveLength(4);
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("In progress: step 1 of 3");
  // The transcript keeps what was said, never the list.
  expect(JSON.stringify(answer.messages)).not.toContain("Find the bug");
});

it("shows a list while the message it came in is still being written", async () => {
  const { shown, run } = chat();
  // The message broke off after the list, so nothing in it was run.
  const model = script([
    [list(0, steps), { stop: "MAX_TOKENS" }],
    [list(0, steps), read],
    [{ text: "Fixed." }],
  ]);
  const answer = await run(model);
  expect(answer.text).toBe("Fixed.");
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("reached the output limit");
  // Sent again, it is the list the user already sees.
  expect(shown).toEqual([{ steps, done: 0 }]);
});

it("leaves steps open that were not reached", async () => {
  const { shown, run } = chat();
  await run(script([[list(0, steps), read], [{ text: "I need the failing input first." }]]));
  expect(shown.at(-1)).toEqual({ steps, done: 0 });
});

it("shows no list where the turn has none", async () => {
  const { run } = chat({ checklist: undefined });
  const model = script([[{ text: "Hello" }]]);
  await run(model);
  expect(tools(model)).not.toContain("update_checklist");
  expect(model.requests[0]!.system).not.toContain("update_checklist");
  // A plan turn proposes work, and a chat without any tools has no steps to take.
  const planning = script([[{ text: "No plan" }]]);
  await expect(chat({ intent: "plan" }).run(planning)).rejects.toThrow();
  expect(tools(planning)).not.toContain("update_checklist");
  const bare = script([[{ text: "Hello" }]]);
  await chat({ repository: undefined }).run(bare);
  expect(tools(bare)).toEqual([]);
});

it("tells the agent where its list stands when a message arrives while it works", async () => {
  const { shown, run } = chat();
  const revised = ["Find the bug", "Fix it in both files", "Add a test", "Run the tests"];
  const model = script([
    [list(0, steps), read],
    [list(1, revised), read],
    [{ text: "Fixed both." }],
  ]);
  const sent = ["Fix b.ts as well, and add a test"];
  const answer = await run(model, { takeSteering: async () => sent.shift() });
  const heard = JSON.stringify(model.requests[1]!.messages.at(-1));
  expect(heard).toContain("Fix b.ts as well");
  expect(heard).toContain("send the whole list again");
  expect(heard).toMatch(/Find the bug.{0,40}in_progress/);
  expect(shown.at(-1)).toEqual({ steps: revised, done: 1 });
  // The chat's history holds the requester's words alone.
  expect(answer.messages).toContainEqual({
    role: "user",
    content: "Fix b.ts as well, and add a test",
  });
  // Without a list there is nothing to say about one.
  const plain = script([[read], [{ text: "Done" }]]);
  const more = ["Be brief"];
  await chat().run(plain, { takeSteering: async () => more.shift() });
  expect(plain.requests[1]!.messages.at(-1)!.content).toEqual([{ type: "text", text: "Be brief" }]);
});

const command = { command: "pnpm test", cwd: ".", timeoutSeconds: 60 };
const passed: ExecutionResult = {
  exitCode: 0,
  durationMs: 100,
  timing: {},
  stdout: "1 passed",
  stderr: "",
  warm: true,
  truncated: false,
};
/** A turn that checks off a step in the same message as the command it then waits for. */
async function acrossCommand(memory: TurnMemory | undefined) {
  const { shown, run } = chat();
  const model = script([
    [list(0, steps), read],
    [list(2), { tool: "run_command", input: command }],
    [{ text: "Tests pass." }],
  ]);
  const receipts: ExecutionReceipt[] = [];
  const execution = { turn: 1, enabled: true, receipts, ...(memory && { memory }) };
  const first = await run(model, { execution });
  expect(first.pending?.operation).toEqual(command);
  receipts.push({ ...first.pending!, turn: 1, completedAt: Date.now(), result: passed });
  const current = shown.at(-1)!;
  const save = async (list: Checklist) => void shown.push(list);
  const answer = await run(model, { execution, checklist: { current, save } });
  expect(answer.text).toBe("Tests pass.");
  expect(shown.at(-1)).toEqual({ steps, done: 3 });
  return model.requests.at(-1)!.messages;
}
const results = (messages: readonly ModelMessage[]) =>
  messages.flatMap(({ role, content }) =>
    role === "tool"
      ? content.flatMap((part) => (part.type === "tool-result" ? [part.toolName] : []))
      : [],
  );

it("checks off a step in the same message as a command, and goes on after it", async () => {
  const messages = await acrossCommand(turnMemories().of("task", 1));
  expect(results(messages)).toEqual([
    "update_checklist",
    "read_file",
    "update_checklist",
    "run_command",
  ]);
  // One message answers both calls of the step.
  expect(messages.filter(({ role }) => role === "tool")).toHaveLength(2);
});

it("goes on with its list after a restart lost the conversation", async () => {
  const messages = await acrossCommand(undefined);
  expect(results(messages)).toEqual(["run_command"]);
  expect(JSON.stringify(messages)).toContain("Your checklist for this request");
});

it("still refuses two real calls in the message of a command", async () => {
  const model = script([
    [read, { tool: "run_command", input: command }, list(0, steps)],
    [{ text: "Could not run." }],
  ]);
  const execution = { turn: 1, enabled: true, receipts: [] };
  const answer = await chat().run(model, { execution });
  expect(answer.pending).toBeUndefined();
  expect(JSON.stringify(model.requests[1]!.messages)).toContain("Send a command alone");
});

it("tells the next turn what an earlier one left open, and nothing of a finished list", async () => {
  const said = async (left: Checklist) => {
    const model = script([[{ text: "Going on." }]]);
    const { shown, run } = chat({}, { left });
    await run(model);
    expect(shown).toEqual([]);
    return JSON.stringify(model.requests[0]!.messages);
  };
  expect(await said({ steps, done: 1 })).toContain("your previous turn ended with");
  expect(await said({ steps, done: 3 })).not.toContain("Find the bug");
});

const keeper = (current?: Checklist) => {
  const save = vi.fn(async () => {});
  return { save, ...keepChecklist({ current, save }) };
};

it("keeps a list readable, and explains one it cannot show", async () => {
  const { definition, save } = keeper();
  const update = (done: number, written: string[] | null, intro: string | null = null) =>
    definition.run("call", { intro, steps: written, done });
  expect(await update(0, null)).toMatchObject({ isError: true });
  expect(await update(0, [])).toMatchObject({ isError: true });
  expect(await update(0, Array(checklistLimits.steps + 1).fill("Step"))).toMatchObject({
    isError: true,
  });
  expect(await update(4, steps)).toMatchObject({ isError: true });
  expect(await update(0, ["Use token=abcdefghijkl"])).toMatchObject({ isError: true });
  expect(save).not.toHaveBeenCalled();
  await update(1, ["  Find\nthe \u200bbug ", " ", "x".repeat(300)], "Two\nlines");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    intro: "Two lines",
    steps: ["Find the bug", "x".repeat(checklistLimits.step - 1) + "…"],
    done: 1,
  });
  // The same again is no news. The opening line stays until there is a new one.
  await update(1, null);
  expect(save).toHaveBeenCalledOnce();
  await update(1, ["Find the bug", "Fix it"]);
  expect(save).toHaveBeenLastCalledWith({
    intro: "Two lines",
    steps: ["Find the bug", "Fix it"],
    done: 1,
  });
  await update(1, ["Find the bug", "Add a test"], "A test instead");
  expect(save).toHaveBeenLastCalledWith({
    intro: "A test instead",
    steps: ["Find the bug", "Add a test"],
    done: 1,
  });
});

it("reminds the agent of a list that has not moved for a while, once in a while", () => {
  const { reminder } = keeper({ steps, done: 1 });
  const call = (toolName: string): ModelMessage => ({
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "1", toolName, input: {} }],
  });
  const reads = Array(10).fill(call("read_file")) as ModelMessage[];
  const said = reminder(reads);
  expect(said).toContain("Fix it");
  expect(reminder(reads.slice(1))).toBeUndefined();
  expect(reminder([...reads, call("update_checklist"), ...reads.slice(1)])).toBeUndefined();
  expect(reminder([...reads, { role: "user", content: said! }, ...reads.slice(1)])).toBeUndefined();
  expect(keeper({ steps, done: 3 }).reminder(reads)).toBeUndefined();
  expect(keeper().reminder(reads)).toBeUndefined();
});

it("refuses an event whose list would break the page", () => {
  const event = (payload: object) =>
    conversationEventSchema.safeParse({
      seq: 1,
      taskId: "task",
      type: "agent.checklist",
      createdAt: "2026-12-25T00:00:00Z",
      payload: { role: "author", messageId: "answer-1", ...payload },
    }).success;
  expect(event({ steps, done: 1 })).toBe(true);
  expect(event({ steps: [], done: 0 })).toBe(false);
  expect(event({ steps: ["Two\nlines"], done: 0 })).toBe(false);
});
