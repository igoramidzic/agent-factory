import type { StoredRow } from "@af/tracing/testing";
import { expect, it } from "vitest";
import { interpret, momentsOf } from "../src/traces";

let ids = 0;
/** One recorded piece of work. Those of a turn come after it, and name it in `turn`. */
const row = (
  type: string,
  name: string,
  start: number,
  { turn, metrics, ...more }: Partial<StoredRow> & { turn?: StoredRow } = {},
): StoredRow => {
  const id = `s${++ids}`;
  return {
    id,
    span_id: id,
    root_span_id: turn?.root_span_id ?? id,
    ...(turn && { span_parents: [turn.span_id] }),
    span_attributes: { name, type },
    metrics: { start, end: start + 1, ...metrics },
    ...more,
  } as StoredRow;
};
const turnOf = (chat: string, turn: number, start: number) =>
  row("task", "turn", start, { metadata: { chat, turn } });

it("finds the calls of each turn, in the order they were made", () => {
  const [first, second, other] = [turnOf("c1", 1, 1), turnOf("c1", 2, 10), turnOf("c9", 1, 2)];
  const recorded = interpret(
    [
      second,
      row("tool", "run_command", 12, {
        turn: second,
        input: { command: "npm test" },
        output: { exitCode: 1 },
        metadata: { exit_code: 1 },
      }),
      first,
      row("tool", "read_file", 3, { turn: first, input: { path: "a" }, output: "text" }),
      row("tool", "list_files", 4, { turn: first, error: "not_found" }),
      // Another chat has nothing to do with this one.
      other,
      row("tool", "web_fetch", 3, { turn: other }),
    ],
    "c1",
    new Map(),
  );
  expect(recorded.calls).toEqual([
    { tool: "read_file", turn: 1, input: { path: "a" }, output: "text", failed: false },
    { tool: "list_files", turn: 1, input: null, output: "", failed: true },
    {
      tool: "run_command",
      turn: 2,
      input: { command: "npm test" },
      output: '{"exitCode":1}',
      failed: false,
    },
  ]);
  expect(recorded.commands).toEqual([{ command: "npm test", exitCode: 1 }]);
  expect(recorded.failure).toBeNull();
});

it("counts what a sub-agent did to the turn that it worked for", () => {
  const [first, second, agent] = [turnOf("c1", 1, 1), turnOf("c1", 2, 10), turnOf("c2", 1, 12)];
  const { calls } = interpret(
    [first, second, agent, row("tool", "read_file", 13, { turn: agent })],
    "c1",
    new Map([["c2", "Reader"]]),
  );
  expect(calls).toMatchObject([{ tool: "read_file", turn: 2, agent: "Reader" }]);
});

it("adds up the requests, and shows calls that the app refused and why the model failed", () => {
  const turn = turnOf("c1", 1, 1);
  const asked = (name: string) => ({ function: { name, arguments: "{}" } });
  const recorded = interpret(
    [
      turn,
      row("llm", "model", 2, {
        turn,
        output: [{ message: { tool_calls: [asked("read_file"), asked("edit_files")] } }],
        metrics: { prompt_tokens: 100, completion_tokens: 7, prompt_cached_tokens: 60 },
      }),
      row("tool", "read_file", 3, { turn }),
      row("llm", "model", 4, { turn, error: "limit", metrics: { prompt_tokens: 20 } }),
    ],
    "c1",
    new Map(),
  );
  expect(recorded.tokens).toEqual({ input: 120, output: 7, cached: 60 });
  expect(recorded.failure).toBe("limit");
  expect(recorded.calls).toMatchObject([
    { tool: "read_file", failed: false },
    { tool: "edit_files", failed: true, output: "It never ran: the app refused the call." },
  ]);
});

it("tells of the work while it goes on, with the model of each request", () => {
  const [turn, agent] = [turnOf("c1", 1, 1), turnOf("c2", 1, 5)];
  delete turn.metrics!.end;
  const asks = (...names: string[]) => [
    {
      message: {
        content: "I look.",
        tool_calls: names.map((name) => ({ function: { name, arguments: '{"path":"a"}' } })),
      },
    },
  ];
  const model = { model: "claude-sonnet" };
  const first = row("llm", "Request", 2, {
    turn,
    metadata: model,
    output: asks("read_file", "carry_out"),
    metrics: { prompt_tokens: 10, completion_tokens: 2 },
  });
  const ran = row("tool", "read_file", 3, { turn, input: { path: "a" }, output: "text" });
  const agents = new Map([["c2", "Reader"]]);
  const rows = [turn, first, ran];
  expect(momentsOf(rows, "c1", agents)).toMatchObject([
    {
      kind: "step",
      at: 2000,
      seconds: 1,
      turn: 1,
      model: "claude-sonnet",
      text: "I look.",
      tokens: { input: 10, output: 2, cached: 0 },
    },
    { kind: "call", id: `${first.id}:0`, tool: "read_file", at: 3000, seconds: 1, output: "text" },
    // It is only recorded once it is over.
    { kind: "call", id: `${first.id}:1`, tool: "carry_out", input: { path: "a" }, seconds: null },
  ]);

  // The app asks a model from within the function, and a sub-agent works for the same message.
  const outer = row("task", "Check what was asked for", 4, { turn });
  const within = { ...row("llm", "Request", 4, { turn }), span_parents: [outer.span_id] };
  const failed = row("llm", "Request", 6, { turn: agent, metadata: model, error: "limit" });
  const later = row("llm", "Request", 7, { turn, metadata: model, output: asks() });
  const all = momentsOf([...rows, outer, within, agent, failed, later], "c1", agents);
  expect(all.filter(({ kind }) => kind === "step")).toMatchObject([
    { text: "I look." },
    { check: "Check what was asked for" },
    { text: "I look.", at: 7000 },
    { agent: "Reader", turn: 1, failure: "limit" },
  ]);
  // The agent went on without it, so it never ran.
  expect(all.find((one) => one.kind === "call" && one.tool === "carry_out")).toMatchObject({
    failed: true,
    seconds: 0,
    output: "It never ran: the app refused the call.",
  });
});
