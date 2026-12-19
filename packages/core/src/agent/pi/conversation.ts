import { runAgentLoop } from "@earendil-works/pi-agent-core";
import type { ModelMessage } from "ai";
import { z } from "zod";
import { AgentError, type ConversationOptions, type ModelStepOptions } from "../loop";
import { compactHistory } from "./compact";
import { estimateContext } from "./context";
import { descriptor, request } from "./model";

const transcript = z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() }));
const system =
  "You are Agent Factory, a coding assistant in a private conversation. Answer from this conversation and your general knowledge. You have no repository, file, command or publishing tools. Never claim to have inspected or changed a project. Ask for relevant excerpts when needed.";

/** A text answer ends this Pi turn. No finish tool, sandbox tools or ambient credentials. */
export async function answer(input: ConversationOptions) {
  const { signal, prompt } = input;
  const options: ModelStepOptions = {
    model: input.model,
    system,
    role: "author",
    signal,
    ...(input.effort && { effort: input.effort }),
    ...(input.contextBudget && { contextBudget: input.contextBudget }),
  };
  const messages: ModelMessage[] = transcript.parse(input.history ?? []);
  messages.push({ role: "user", content: prompt });
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  const context = estimateContext(options, {}, messages);
  await compactHistory(options, messages, usage, context);

  let text = "";
  let buffer = "";
  let last = 0;
  async function flush() {
    if (!buffer) return;
    signal.throwIfAborted();
    await input.onText(buffer);
    buffer = "";
    last = Date.now();
  }
  await runAgentLoop(
    [{ role: "user", content: prompt, timestamp: Date.now() }],
    { messages: [], tools: [] },
    { model: descriptor, convertToLlm: () => [], finishTurn: () => ({ action: "end" }) },
    () => {},
    signal,
    async () => {
      const response = await request(
        options,
        system,
        messages,
        usage,
        undefined,
        8192,
        async (delta) => {
          text += delta;
          buffer += delta;
          if (Date.now() - last >= 60 || buffer.length >= 1024) await flush();
        },
      );
      await flush();
      if ((await response.result()).stopReason !== "stop" || !text.trim())
        throw new AgentError("no_result", "The answer was incomplete.");
      return response;
    },
  );
  signal.throwIfAborted();
  messages.push({ role: "assistant", content: text });
  return { messages, usage, text };
}
