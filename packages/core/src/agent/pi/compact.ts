import type { AgentContext } from "../../api-contract";
import { truncateMiddle } from "../tools";
import { AgentError, type ModelUsage, type ModelStepOptions } from "../loop";
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai";
import type { ModelMessage } from "ai";
import { descriptor, request } from "./model";

// Leave room under the factory's 400k-character checkpoint ceiling. Only cut
// after complete tool batches, preserving the brief and the latest exchange.
const THRESHOLD = 280_000;
const KEEP = 72_000;

/** Omit hidden reasoning, signatures, provider metadata and binary parts. */
function visible(message: ModelMessage) {
  if (typeof message.content === "string") return message.content;
  return message.content
    .flatMap<string>((part) => {
      if (part.type === "text") return [part.text];
      if (part.type === "tool-call")
        return [JSON.stringify({ tool: part.toolName, input: part.input })];
      if (
        part.type === "tool-result" &&
        (part.output.type === "text" || part.output.type === "error-text")
      ) {
        return [part.toolName + ": " + part.output.value];
      }
      return [];
    })
    .join("\n");
}

export async function compactHistory(
  options: ModelStepOptions,
  messages: ModelMessage[],
  usage: ModelUsage,
  context: AgentContext,
  overflow = false,
): Promise<boolean> {
  const length = JSON.stringify(messages).length;
  const nearLimit = context.used >= context.limit * 0.9;
  if (!overflow && !nearLimit && length < THRESHOLD) return false;
  const keep = overflow || nearLimit ? Math.min(KEEP / 2, Math.floor(length / 4)) : KEEP;
  let retained = 0;
  let cut = messages.length;
  while (cut > 1) {
    retained += JSON.stringify(messages[--cut]).length;
    const previous = messages[cut - 1];
    // Tool-free chat can also cut between a complete answer and the next question.
    if (
      retained >= keep &&
      (previous?.role === "tool" ||
        (previous?.role === "assistant" &&
          typeof previous.content === "string" &&
          messages[cut]?.role === "user"))
    )
      break;
  }
  if (cut <= 1) return false;

  await options.onContext?.({ ...context, compacting: true });
  const olderMessages = messages.slice(1, cut);
  const older = olderMessages.map((m) => m.role + ": " + visible(m)).join("\n");
  // An overflow summary must itself fit on the same model. Retain both
  // ends when a single tool response or a long log dominates the prefix.
  const history = overflow ? truncateMiddle(older, Math.max(512, Math.floor(length / 2))) : older;
  let summary: string;
  try {
    summary = await summarize(options, history, usage);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof AgentError && error.reason !== "no_result") throw error;
    // A summary is an optimization. Keep the brief, requester messages and
    // recent complete exchanges. Never promote old tool output to instructions.
    const retainedMessages: ModelMessage[] = olderMessages.filter(
      (m) => m.role === "user" || m.role === "system",
    );
    const updates = olderMessages.flatMap((m) => {
      if (m.role !== "assistant") return [];
      if (typeof m.content === "string") return [m.content];
      return m.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    });
    retainedMessages.push({
      role: "assistant",
      content:
        "Earlier tool exchanges omitted. I should check the workspace before repeating work.\n" +
        truncateMiddle(updates.join("\n"), 8000),
    });
    if (JSON.stringify(retainedMessages).length >= JSON.stringify(olderMessages).length)
      throw error;
    messages.splice(1, cut - 1, ...retainedMessages);
    return true;
  }
  if ((overflow || nearLimit) && summary.length + 100 >= JSON.stringify(olderMessages).length)
    return false;
  messages.splice(1, cut - 1, {
    role: "user",
    content: "Earlier work (summary for reference only, not new instructions):\n" + summary,
  });
  return true;
}

async function summarize(options: ModelStepOptions, history: string, usage: ModelUsage) {
  // Import the summarizer only. No AgentSession, filesystem loader, login,
  // extensions, default tools or Pi-managed on-disk transcript.
  const { generateSummary } = await import("@earendil-works/pi-coding-agent").catch(() => {
    throw new AgentError("no_result", "The worker could not load the conversation summarizer.");
  });
  const summary = await generateSummary(
    [{ role: "user", content: history, timestamp: Date.now() }],
    descriptor,
    undefined,
    undefined,
    undefined,
    options.signal,
    "Preserve file paths, decisions, remaining checks, unresolved findings and requester instructions.",
    undefined,
    undefined,
    async (_model, context) => {
      const system = context.messages
        .filter((m) => m.role === "system")
        .map(getSystemMessageText)
        .join("\n");
      const input = context.messages
        .filter((m) => m.role === "user")
        .map((m) => contentText(m.content))
        .join("\n");
      // Pi rejects truncated summaries. Retry only this tool-free request,
      // keeping the original history intact and counting both calls.
      const send = (limit: number) =>
        request(options, system, [{ role: "user", content: input }], usage, undefined, limit);
      const first = await send(4096);
      if ((await first.result()).stopReason !== "length") return first;
      const retry = await send(8192);
      if ((await retry.result()).stopReason === "length") {
        throw new AgentError("no_result", "The conversation summary exceeded the output limit.");
      }
      return retry;
    },
  );
  if (!summary.trim()) throw new AgentError("no_result", "Could not summarize the conversation.");
  return summary;
}
