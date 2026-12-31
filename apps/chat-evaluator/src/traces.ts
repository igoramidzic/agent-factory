/**
 * Reads what a chat service recorded of its own work: each request to the model and each call of a
 * tool. It is the record that Braintrust gets elsewhere, so nothing in the service is there for tests.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { CallMoment, Evidence, StepMoment, ToolCall } from "@af/chat-cases";
import type { ModelFailure } from "@af/models/watched";
import type { FakeBraintrust, StoredRow } from "@af/tracing/testing";

export type Failure = ModelFailure;

export interface Recorded {
  calls: ToolCall[];
  commands: Evidence["commands"];
  /** Why the last request to the model of a turn failed. */
  failure: Failure | null;
  tokens: { input: number; output: number; cached: number };
}

const FAILURES: readonly string[] = [
  "limit",
  "key",
  "unknown_model",
  "busy",
  "rejected",
  "unreachable",
] satisfies Failure[];
/** The service sends its rows about once a second. */
const LAST_ROWS_MS = 8000;

const text = (value: unknown) =>
  typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
const number = (value: unknown) => (typeof value === "number" ? value : 0);
const startOf = ({ metrics }: StoredRow) => number(metrics?.start);

/** `agents`: the sub-agents of the chat, by the ID of their own chat. */
export async function readTraces(
  traces: Pick<FakeBraintrust, "rows">,
  chat: string,
  agents: Map<string, string>,
): Promise<Recorded> {
  const until = Date.now() + LAST_ROWS_MS;
  for (let quiet = 0, count = -1; quiet < 5 && Date.now() < until; await sleep(300)) {
    const rows = traces.rows();
    const open = rows.some(({ metrics }) => metrics?.start && !metrics.end);
    quiet = rows.length === count && !open ? quiet + 1 : 0;
    count = rows.length;
  }
  return interpret(traces.rows(), chat, agents);
}

interface Work {
  turn: StoredRow;
  /** The message it was for, and the sub-agent that did it. */
  at: { turn: number; agent?: string };
  tools: StoredRow[];
  requests: StoredRow[];
}

/** What was done in each turn of this chat and its sub-agents. */
function workOf(all: readonly StoredRow[], chat: string, agents: Map<string, string>): Work[] {
  const rows = [...all].sort((a, b) => startOf(a) - startOf(b));
  const turns = rows.flatMap((row) => {
    const { chat: id, turn } = row.metadata ?? {};
    const known = id === chat || agents.has(String(id));
    return !row.span_parents && known
      ? [{ row, turn: number(turn), agent: agents.get(String(id)) }]
      : [];
  });
  const mainTurns = turns.filter(({ agent }) => !agent);
  /** The main chat's turn that a sub-agent worked for, by when it began. */
  const turnAt = (at: number) =>
    mainTurns.findLast(({ row }) => startOf(row) <= at)?.turn ?? mainTurns[0]?.turn ?? 1;
  return turns.map(({ row, turn, agent }) => {
    const own = rows.filter(({ root_span_id }) => root_span_id === row.root_span_id);
    const of = (type: string) => own.filter(({ span_attributes }) => span_attributes.type === type);
    return {
      turn: row,
      at: { turn: agent ? turnAt(startOf(row)) : turn, ...(agent && { agent }) },
      tools: of("tool"),
      requests: of("llm"),
    };
  });
}

const callOf = ({ span_attributes, input, output, error }: StoredRow) => ({
  tool: span_attributes.name,
  input: (input ?? null) as unknown,
  output: text(output),
  failed: !!error,
});
const tokensOf = ({ metrics }: StoredRow) => ({
  input: number(metrics?.prompt_tokens),
  output: number(metrics?.completion_tokens),
  cached: number(metrics?.prompt_cached_tokens),
});
const REFUSED = "It never ran: the app refused the call.";

export function interpret(
  all: readonly StoredRow[],
  chat: string,
  agents: Map<string, string>,
): Recorded {
  const recorded: Recorded = {
    calls: [],
    commands: [],
    failure: null,
    tokens: { input: 0, output: 0, cached: 0 },
  };
  for (const { at, tools, requests } of workOf(all, chat, agents)) {
    for (const row of tools) {
      const call = { ...at, ...callOf(row) };
      recorded.calls.push(call);
      const command = (call.input as { command?: unknown } | null)?.command;
      if (call.tool === "run_command" && typeof command === "string") {
        const code = row.metadata?.exit_code;
        recorded.commands.push({ command, exitCode: typeof code === "number" ? code : null });
      }
    }
    for (const { ran, tool, input } of askedFor(requests, tools))
      if (!ran) recorded.calls.push({ ...at, tool, input, output: REFUSED, failed: true });
    for (const request of requests) {
      const { input, output, cached } = tokensOf(request);
      recorded.tokens.input += input;
      recorded.tokens.output += output;
      recorded.tokens.cached += cached;
    }
    const failure = requests.at(-1)?.error;
    if (typeof failure === "string" && FAILURES.includes(failure))
      recorded.failure ??= failure as Failure;
  }
  return recorded;
}

const milliseconds = (seconds: unknown) => Math.round(1000 * number(seconds));
const timeOf = ({ metrics }: StoredRow) => ({
  at: milliseconds(metrics?.start),
  seconds: Math.max(0, number(metrics?.end) - number(metrics?.start)),
});

/** The same work as it can be shown while it goes on: each request to a model, and each call. */
export function momentsOf(
  all: readonly StoredRow[],
  chat: string,
  agents: Map<string, string>,
): (StepMoment | CallMoment)[] {
  return workOf(all, chat, agents).flatMap(({ turn, at, tools, requests }) => {
    const names = new Map(
      all.map(({ span_id, span_attributes }) => [span_id, span_attributes.name]),
    );
    const steps = requests.map((row): StepMoment => {
      const [parent] = row.span_parents ?? [];
      // The agent's own requests are right below its turn. The app asks from within a function.
      const check = parent === turn.span_id ? undefined : names.get(parent ?? "");
      return {
        kind: "step",
        id: row.id,
        ...timeOf(row),
        ...at,
        model: text(row.metadata?.model) || row.span_attributes.name,
        text: messageOf(row)?.content ?? "",
        tokens: tokensOf(row),
        ...(typeof row.error === "string" && { failure: row.error }),
        ...(check && { check }),
      };
    });
    const asked = askedFor(requests, tools);
    const calls = asked.map(({ id, request, ran, tool, input }): CallMoment => {
      const common = { kind: "call" as const, id, ...at };
      if (ran) return { ...common, ...callOf(ran), ...timeOf(ran) };
      const { at: began, seconds } = timeOf(request);
      // It is only recorded once it is over. The agent goes on when all of its calls are.
      const over = !!turn.metrics?.end || requests.some((one) => startOf(one) > startOf(request));
      return {
        ...common,
        at: began + milliseconds(seconds),
        seconds: over ? 0 : null,
        tool,
        input: parsed(input),
        output: over ? REFUSED : "",
        failed: over,
      };
    });
    const byItself = tools.filter((row) => !asked.some(({ ran }) => ran === row));
    return [
      ...steps,
      ...calls,
      ...byItself.map((row): CallMoment => ({
        kind: "call",
        id: row.id,
        ...at,
        ...callOf(row),
        ...timeOf(row),
      })),
    ];
  });
}

function parsed(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
}

interface Message {
  content?: string | null;
  tool_calls?: { function: { name: string; arguments: string } }[];
}
const messageOf = ({ output }: StoredRow) =>
  ((Array.isArray(output) ? output : []) as { message?: Message }[])[0]?.message;

/**
 * Every call that the model wrote. Those without `ran` have not run yet, or never did because what the
 * model gave did not fit the tool.
 */
function askedFor(requests: StoredRow[], tools: StoredRow[]) {
  const left = [...tools];
  return requests.flatMap((request) =>
    (messageOf(request)?.tool_calls ?? []).map(
      ({ function: { name, arguments: input } }, index) => {
        const found = left.findIndex(({ span_attributes }) => span_attributes.name === name);
        const [ran] = found < 0 ? [] : left.splice(found, 1);
        return { id: `${request.id}:${index}`, request, ran, tool: name, input };
      },
    ),
  );
}
