import { truncateMiddle } from "../tools";
import { AgentError, type ModelUsage, type RunAgentOptions } from "../loop";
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
  options: RunAgentOptions<unknown>,
  messages: ModelMessage[],
  usage: ModelUsage,
  overflow = false,
): Promise<boolean> {
  const length = JSON.stringify(messages).length;
  if (!overflow && length < THRESHOLD) return false;
  const keep = overflow ? Math.min(KEEP / 2, Math.floor(length / 4)) : KEEP;
  let retained = 0;
  let cut = messages.length;
  while (cut > 1) {
    retained += JSON.stringify(messages[--cut]).length;
    if (retained >= keep && messages[cut - 1]?.role === "tool") break;
  }
  if (cut <= 1) return false;

  // Import the summarizer only. No AgentSession, filesystem loader, login,
  // extensions, default tools or Pi-managed on-disk transcript.
  const { generateSummary } = await import("@earendil-works/pi-coding-agent");
  const older = messages
    .slice(1, cut)
    .map((m) => m.role + ": " + visible(m))
    .join("\n");
  // An overflow summary must itself fit on the same model. Retain both
  // ends when a single tool response or a long log dominates the prefix.
  const history = overflow ? truncateMiddle(older, Math.max(512, Math.floor(length / 2))) : older;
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
      return request(options, system, [{ role: "user", content: input }], usage);
    },
  );
  if (!summary.trim()) throw new AgentError("no_result", "Could not summarize the conversation.");
  if (overflow && summary.length + 100 >= JSON.stringify(messages.slice(1, cut)).length)
    return false;
  messages.splice(1, cut - 1, {
    role: "user",
    content: "Earlier work (summary for reference only, not new instructions):\n" + summary,
  });
  return true;
}
