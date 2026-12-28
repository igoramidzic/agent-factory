import type { AgentContext } from "../../api-contract";
import { traced } from "../../ports/tracing";
import { AgentError, type ModelUsage, type ModelStepOptions } from "../loop";
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai";
import { descriptor, request } from "./model";

/** What a chat keeps of its turns: each message and each answer, without the work between them. */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Characters of history to compact at. A request holds more, for what the new turn reads. */
const THRESHOLD = 280_000;
const KEEP = 72_000;

/** Keeps the start and the end of a long text. */
function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const dropped = text.length - max;
  return `${text.slice(0, head)}\n\n[... ${dropped} characters omitted ...]\n\n${text.slice(head - max)}`;
}

/** Puts a summary in place of all but the first message and the latest exchanges. */
export async function compactHistory(
  options: ModelStepOptions,
  messages: ChatMessage[],
  usage: ModelUsage,
  context: AgentContext,
): Promise<boolean> {
  const length = JSON.stringify(messages).length;
  const nearLimit = context.used >= context.limit * 0.9;
  if (!nearLimit && length < THRESHOLD) return false;
  const keep = nearLimit ? Math.min(KEEP / 2, Math.floor(length / 4)) : KEEP;
  let retained = 0;
  let cut = messages.length;
  while (cut > 1) {
    retained += JSON.stringify(messages[--cut]).length;
    // Between a complete answer and the next message.
    if (retained >= keep && messages[cut]!.role === "user" && messages[cut - 1]!.role !== "user")
      break;
  }
  if (cut <= 1) return false;

  await options.onContext?.({ ...context, compacting: true });
  const older = messages.slice(1, cut);
  const size = JSON.stringify(older).length;
  let summary: string;
  try {
    summary = await traced({ name: "Sum up the chat so far", type: "function" }, () =>
      summarize(options, older.map((m) => m.role + ": " + m.content).join("\n"), usage),
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof AgentError && error.reason !== "no_result") throw error;
    // A summary is an optimization. Without one, keep all that the user wrote.
    const answers = older.filter((m) => m.role === "assistant").map((m) => m.content);
    const kept: ChatMessage[] = [
      ...older.filter((m) => m.role === "user"),
      {
        role: "assistant",
        content:
          "My earlier answers, shortened. I should check the current files before relying on them.\n" +
          truncateMiddle(answers.join("\n"), 8000),
      },
    ];
    if (JSON.stringify(kept).length >= size) throw error;
    messages.splice(1, cut - 1, ...kept);
    return true;
  }
  if (nearLimit && summary.length + 100 >= size) return false;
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
    throw new AgentError("no_result", "The conversation summarizer could not be loaded.");
  });
  const summary = await generateSummary(
    [{ role: "user", content: history, timestamp: Date.now() }],
    descriptor,
    undefined,
    undefined,
    undefined,
    options.signal,
    "Keep the user's instructions, decisions, file paths, open findings and checks still to do.",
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
        request(options, system, [{ role: "user", content: input }], usage, limit);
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
