/**
 * A provider-neutral tool-use loop. It owns the conversation; the model port only
 * translates one turn. History is strictly append-only (providers that bind
 * reasoning blocks to the conversation reject edited history), so tool output is
 * truncated once, when it is created, and never rewritten.
 */

import type { z } from "zod";
import type { AgentRole } from "../domain";
import type {
  ContentBlock,
  Effort,
  ModelMessage,
  ModelProvider,
  ModelUsage,
  ToolSpec,
} from "../ports/model";

export interface ToolOutput {
  content: string;
  isError?: boolean;
}

export interface AgentTool<Input = unknown> {
  spec: ToolSpec;
  schema: z.ZodType<Input>;
  /** One line for the progress stream, e.g. the command or the path. */
  describe(input: Input): string;
  run(input: Input): Promise<ToolOutput>;
}

export type AgentEvent =
  | { type: "message"; role: AgentRole; text: string }
  | { type: "tool"; role: AgentRole; tool: string; summary: string };

export interface RunAgentOptions<Result> {
  role: AgentRole;
  model: ModelProvider;
  modelName: string;
  system: string;
  prompt: string;
  /**
   * An earlier conversation of the same agent (the `messages` of a previous run).
   * The run continues it: `prompt` becomes the next user message, so the agent
   * keeps everything it learned before.
   */
  history?: readonly ModelMessage[];
  tools: AgentTool[];
  /** The agent finishes by calling this tool; its validated input is the result. */
  finish: { spec: ToolSpec; schema: z.ZodType<Result> };
  maxTurns: number;
  effort?: Effort;
  maxOutputTokens?: number;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface AgentRun<Result> {
  result: Result;
  turns: number;
  usage: ModelUsage;
  /** The model that served the last turn. */
  model: string;
  /** The whole conversation, closed so that a later run can continue it. */
  messages: ModelMessage[];
}

export class AgentError extends Error {
  constructor(
    readonly reason: "refusal" | "max_turns" | "no_result" | "aborted",
    message: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}

const MAX_NUDGES = 2;

const NUDGE_SUBMIT = "You have not submitted a result.";
const NUDGE_BUDGET = "You have used your turn budget.";

/** True for the loop's own reminders, as opposed to a prompt that starts a run. */
export function isNudge(text: string): boolean {
  return text.startsWith(NUDGE_SUBMIT) || text.startsWith(NUDGE_BUDGET);
}

/**
 * The first message list of a run. A continued conversation ends with the tool
 * results that closed the previous run (never sent to the model yet), so the new
 * prompt joins that message: roles keep alternating and no sent message changes.
 */
function openConversation(history: readonly ModelMessage[], prompt: string): ModelMessage[] {
  const text: ContentBlock = { type: "text", text: prompt };
  const last = history.at(-1);
  if (last?.role === "user") {
    return [...history.slice(0, -1), { role: "user", content: [...last.content, text] }];
  }
  return [...history, { role: "user", content: [text] }];
}

export async function runAgent<Result>(
  options: RunAgentOptions<Result>,
): Promise<AgentRun<Result>> {
  const { role, model, finish, tools } = options;
  const toolsByName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const specs = [...tools.map((tool) => tool.spec), finish.spec];
  const messages = openConversation(options.history ?? [], options.prompt);
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  let nudges = 0;

  for (let turn = 1; turn <= options.maxTurns + MAX_NUDGES; turn++) {
    if (options.signal?.aborted) throw new AgentError("aborted", "The run was cancelled.");

    const response = await model.generate({
      model: options.modelName,
      system: options.system,
      messages,
      tools: specs,
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    usage.cachedInputTokens += response.usage.cachedInputTokens;

    if (response.stopReason === "refusal") {
      throw new AgentError("refusal", `The model declined to continue as ${role}.`);
    }

    messages.push({ role: "assistant", content: response.content });
    for (const block of response.content) {
      if (block.type === "text" && block.text.trim().length > 0) {
        await options.onEvent?.({ type: "message", role, text: block.text.trim() });
      }
    }

    const calls = response.content.filter(
      (block): block is Extract<ContentBlock, { type: "tool_call" }> => block.type === "tool_call",
    );

    if (calls.length === 0) {
      // The model stopped without submitting. Remind it, a bounded number of times.
      if (nudges >= MAX_NUDGES) break;
      nudges++;
      messages.push({
        role: "user",
        content: [
          {
            type: "text",
            text: `${NUDGE_SUBMIT} When your work is complete, call the \`${finish.spec.name}\` tool; that is the only way to finish.`,
          },
        ],
      });
      continue;
    }

    // A response cut off at the output limit may carry a silently truncated tool
    // input. Never run those; ask for the calls again, smaller.
    const truncated = response.stopReason === "max_tokens";
    const outOfTurns = turn >= options.maxTurns;
    const results: ContentBlock[] = [];

    for (const [index, call] of calls.entries()) {
      if (truncated) {
        results.push(
          errorResult(
            call.id,
            "Your response was cut off before this call was complete, so it was not run. Repeat it, splitting large writes into smaller calls.",
          ),
        );
        continue;
      }
      if (call.name === finish.spec.name) {
        const parsed = finish.schema.safeParse(call.input);
        if (parsed.success) {
          // Close the conversation so it can be continued later: every call of
          // this turn gets its result, including the ones that will never run.
          results.push({ type: "tool_result", toolCallId: call.id, content: "Submitted." });
          for (const skipped of calls.slice(index + 1)) {
            results.push(errorResult(skipped.id, "Not run: the result was already submitted."));
          }
          messages.push({ role: "user", content: results });
          return { result: parsed.data, turns: turn, usage, model: response.model, messages };
        }
        results.push(errorResult(call.id, `Invalid input: ${formatIssues(parsed.error)}`));
        continue;
      }
      const tool = toolsByName.get(call.name);
      if (!tool) {
        results.push(errorResult(call.id, `Unknown tool "${call.name}".`));
        continue;
      }
      const parsed = tool.schema.safeParse(call.input);
      if (!parsed.success) {
        results.push(errorResult(call.id, `Invalid input: ${formatIssues(parsed.error)}`));
        continue;
      }
      await options.onEvent?.({
        type: "tool",
        role,
        tool: call.name,
        summary: tool.describe(parsed.data),
      });
      try {
        const output = await tool.run(parsed.data);
        results.push({
          type: "tool_result",
          toolCallId: call.id,
          content: output.content,
          ...(output.isError ? { isError: true } : {}),
        });
      } catch (error) {
        results.push(errorResult(call.id, `Tool failed: ${errorMessage(error)}`));
      }
    }

    if (outOfTurns) {
      if (nudges >= MAX_NUDGES) break;
      nudges++;
      results.push({
        type: "text",
        text: `${NUDGE_BUDGET} Stop working and call \`${finish.spec.name}\` now with the state of the work as it is.`,
      });
    }
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  throw new AgentError(
    nudges >= MAX_NUDGES ? "no_result" : "max_turns",
    `The ${role} did not submit a result within its turn budget.`,
  );
}

function errorResult(toolCallId: string, content: string): ContentBlock {
  return { type: "tool_result", toolCallId, content, isError: true };
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
