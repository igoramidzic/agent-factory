/** How a turn goes on after what it stopped for: a command, an edit, a move or a push. */

import type { ModelMessage, ToolModelMessage } from "ai";
import type { ExecutionReceipt, PushReceipt, RefusedPush } from "../../ports/execution";
import { amendSpan } from "../../ports/tracing";
import { checklistTool } from "../checklist";
import type { ConversationOptions, ModelStepOptions } from "../loop";
import { moveTool } from "../move";
import { offerName, pushedArguments, pushText } from "../publication-offer";
import { receiptText, receiptTool } from "../receipts";
import { modelKey, portable } from "./model";

interface Outcome {
  text: string;
  isError?: true;
}

const toolResult = (
  toolCallId: string,
  toolName: string,
  { text: value, isError }: Outcome,
): ToolModelMessage => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId,
      toolName,
      output: { type: isError ? "error-text" : "text", value },
    },
  ],
});

/** The call that this run waited for was recorded as it stopped. This is what came of it since. */
function traceWaited(
  command: ExecutionReceipt | undefined,
  push: PushReceipt | RefusedPush | undefined,
  tool: string | undefined,
) {
  if (push && !("refused" in push))
    amendSpan({
      name: offerName,
      type: "tool",
      key: push.toolCallId,
      endedAt: push.completedAt,
      output: () => pushText(push).text,
      facts: { phase: push.receipt.phase },
      ...(push.receipt.phase !== "published" && { error: "push_" + push.receipt.phase }),
    });
  else if (command) {
    const { exitCode, durationMs, warm, truncated, failure, boxFailure } = command.result;
    amendSpan({
      name: tool ?? receiptTool(command),
      type: "tool",
      key: command.toolCallId,
      endedAt: command.completedAt,
      output: () => receiptText(command, tool),
      facts: { exit_code: exitCode, warm, truncated, box_failure: boxFailure },
      metrics: durationMs === null ? {} : { run_seconds: durationMs / 1000 },
      ...(failure && { error: "command_" + failure }),
    });
  }
}

/** The model's own messages up to the call it stopped at, and the calls of that step. */
function keptMessages(
  execution: ConversationOptions["execution"],
  model: ModelStepOptions["model"],
) {
  const memory = execution?.memory?.take();
  if (!memory) return;
  const messages = memory.model === modelKey(model) ? memory.messages : portable(memory.messages);
  // Checking off a step can come in the same message, and was answered before the run stopped.
  const answered =
    messages.at(-1)?.role === "tool" ? (messages.pop() as ToolModelMessage).content : [];
  const last = messages.at(-1);
  const calls =
    last?.role === "assistant" && typeof last.content !== "string"
      ? last.content.filter((part) => part.type === "tool-call")
      : [];
  const waiting = calls.filter((part) => part.toolName !== checklistTool);
  return { messages, answered, calls, call: waiting.length === 1 ? waiting[0] : undefined };
}

/** The validated calls and their results, as the store has them, in the order they ended. */
const storedCalls = (receipts: (ExecutionReceipt | PushReceipt)[]) =>
  receipts
    .toSorted((a, b) => a.completedAt - b.completedAt)
    .flatMap((receipt): ModelMessage[] => {
      const { toolCallId } = receipt;
      const [toolName, input, came] =
        "receipt" in receipt
          ? [offerName, pushedArguments(receipt), pushText(receipt)]
          : [
              receiptTool(receipt),
              receipt.edit ?? receipt.operation,
              { text: receiptText(receipt) },
            ];
      return [
        { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName, input }] },
        toolResult(toolCallId, toolName, came),
      ];
    });

/**
 * The messages a run starts with. When this process still has the model's own from before what it
 * waited for, those go on: they hold what it read and why, which the store never keeps.
 */
export function startingMessages({
  execution,
  model,
  pinned,
  calls,
  moved,
  fresh,
}: {
  execution: ConversationOptions["execution"];
  model: ModelStepOptions["model"];
  /** The turn has a repository, without which no earlier call can count. */
  pinned: boolean;
  /** The turn's commands and edits so far. */
  calls: ExecutionReceipt[];
  /** What to say to a call that asked to move, when this run started where it asked to go. */
  moved: (() => string) | undefined;
  /** The history and the request, for a run that starts from the store. */
  fresh: () => ModelMessage[];
}): ModelMessage[] {
  const kept = pinned ? keptMessages(execution, model) : undefined;
  const call = kept?.call;
  const waited = calls.at(-1);
  const push = execution?.push;
  let outcome: Outcome | undefined;
  if (moved && call?.toolName === moveTool) outcome = { text: moved() };
  else if (push && call?.toolCallId === push.toolCallId) outcome = pushText(push);
  else if (call && call.toolCallId === waited?.toolCallId)
    outcome = { text: receiptText(waited, call.toolName) };
  if (execution?.checkpoint) traceWaited(waited, push, call?.toolName);

  if (kept && call && outcome) {
    const { content } = toolResult(call.toolCallId, call.toolName, outcome);
    const results = [...kept.answered, ...content];
    return [
      ...kept.messages,
      {
        role: "tool",
        // One message answers every call of that step, in the order they were made.
        content: kept.calls.flatMap(({ toolCallId }) =>
          results.filter(
            (entry) => entry.type === "tool-result" && entry.toolCallId === toolCallId,
          ),
        ),
      },
    ];
  }
  const pushed = push && "receipt" in push ? [push] : [];
  return [...fresh(), ...(pinned ? storedCalls([...calls, ...pushed]) : [])];
}
