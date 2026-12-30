/**
 * Reads what a chat service recorded of its own work: each request to the model and each call of a
 * tool. It is the record that Braintrust gets elsewhere, so nothing in the service is there for tests.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { Evidence, ToolCall } from "@af/chat-cases";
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

export function interpret(
  all: readonly StoredRow[],
  chat: string,
  agents: Map<string, string>,
): Recorded {
  const rows = [...all].sort((a, b) => startOf(a) - startOf(b));
  /** The turns of this chat and its sub-agents. */
  const turns = new Map(
    rows.flatMap((row) => {
      const { chat: id, turn } = row.metadata ?? {};
      const known = id === chat || agents.has(String(id));
      return !row.span_parents && known
        ? [[row.root_span_id, { row, turn: number(turn), agent: agents.get(String(id)) }] as const]
        : [];
    }),
  );
  const mainTurns = [...turns.values()].filter(({ agent }) => !agent);
  /** The main chat's turn that a sub-agent worked for, by when it began. */
  const turnAt = (at: number) =>
    mainTurns.findLast(({ row }) => startOf(row) <= at)?.turn ?? mainTurns[0]?.turn ?? 1;

  const recorded: Recorded = {
    calls: [],
    commands: [],
    failure: null,
    tokens: { input: 0, output: 0, cached: 0 },
  };
  for (const [root, { row: head, turn, agent }] of turns) {
    const own = rows.filter((row) => row.root_span_id === root);
    const at = { turn: agent ? turnAt(startOf(head)) : turn, ...(agent && { agent }) };
    const tools = own.filter(({ span_attributes }) => span_attributes.type === "tool");
    const requests = own.filter(({ span_attributes }) => span_attributes.type === "llm");
    for (const { span_attributes, input, output, error, metadata } of tools) {
      const { name } = span_attributes;
      recorded.calls.push({
        tool: name,
        ...at,
        input: input ?? null,
        output: text(output),
        failed: !!error,
      });
      const command = (input as { command?: unknown } | null)?.command;
      if (name === "run_command" && typeof command === "string") {
        const code = metadata?.exit_code;
        recorded.commands.push({ command, exitCode: typeof code === "number" ? code : null });
      }
    }
    recorded.calls.push(...refused(requests, tools).map((call) => ({ ...call, ...at })));
    for (const { metrics } of requests) {
      recorded.tokens.input += number(metrics?.prompt_tokens);
      recorded.tokens.output += number(metrics?.completion_tokens);
      recorded.tokens.cached += number(metrics?.prompt_cached_tokens);
    }
    const failure = requests.at(-1)?.error;
    if (typeof failure === "string" && FAILURES.includes(failure))
      recorded.failure ??= failure as Failure;
  }
  return recorded;
}

interface Asked {
  function: { name: string; arguments: string };
}

/** Calls that the model wrote and that never ran, because what it gave did not fit the tool. */
function refused(requests: StoredRow[], tools: StoredRow[]) {
  const left = tools.map(({ span_attributes }) => span_attributes.name);
  const asked = requests.flatMap(({ output }) => {
    const [choice] = (Array.isArray(output) ? output : []) as {
      message?: { tool_calls?: Asked[] };
    }[];
    return choice?.message?.tool_calls ?? [];
  });
  return asked.flatMap(({ function: { name, arguments: input } }) => {
    const index = left.indexOf(name);
    if (index >= 0) {
      left.splice(index, 1);
      return [];
    }
    return [{ tool: name, input, output: "It never ran: the app refused the call.", failed: true }];
  });
}
