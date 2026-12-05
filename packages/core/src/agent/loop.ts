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

export async function runAgent<Result>(
  options: RunAgentOptions<Result>,
): Promise<AgentRun<Result>> {
  const { role, model, finish, tools } = options;
  const toolsByName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const specs = [...tools.map((tool) => tool.spec), finish.spec];
  const messages: ModelMessage[] = [
    { role: "user", content: [{ type: "text", text: options.prompt }] },
  ];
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
            text: `You have not submitted a result. When your work is complete, call the \`${finish.spec.name}\` tool; that is the only way to finish.`,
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

    for (const call of calls) {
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
          return { result: parsed.data, turns: turn, usage, model: response.model };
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
        text: `You have used your turn budget. Stop working and call \`${finish.spec.name}\` now with the state of the work as it is.`,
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
