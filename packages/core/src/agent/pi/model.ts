/**
 * Pi schedules turns. Only the factory's injected LanguageModel can send a
 * request, including summaries. Keep original AI SDK assistant messages intact
 * for provider metadata (e.g. signed reasoning) and task recovery.
 */
import { AgentError, type ModelUsage, type ModelStepOptions } from "../loop";
import {
  createAssistantMessageEventStream,
  getOverflowPatterns,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import {
  streamText,
  type AssistantModelMessage,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { z } from "zod";

// Scheduling only. No routable URL or credential. The meter uses the actual model ID.
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const descriptor: Model<string> = {
  api: "factory",
  provider: "factory",
  id: "factory",
  name: "factory",
  baseUrl: "",
  reasoning: false,
  input: ["text"],
  cost,
  contextWindow: 100_000,
  maxTokens: 32_000,
};

export class ContextOverflow extends AgentError {
  constructor() {
    super(
      "no_result",
      "The model's context window is too small for this request.",
      "context_limit",
    );
  }
}

export const modelKey = (model: LanguageModel) =>
  typeof model === "string" ? model : model.provider + ":" + model.modelId;

/**
 * A turn's messages for another model than the one that wrote them: what it said, called and was
 * told. Its thinking goes, all of it, because providers sign that for the model it came from.
 */
export const portable = (messages: ModelMessage[]): ModelMessage[] =>
  messages.map((message) => {
    if (message.role !== "assistant" || typeof message.content === "string") return message;
    const content: Exclude<AssistantModelMessage["content"], string> = [];
    for (const part of message.content) {
      if (part.type === "text" && part.text) content.push({ type: "text", text: part.text });
      if (part.type !== "tool-call") continue;
      const { type, toolCallId, toolName, input } = part;
      content.push({ type, toolCallId, toolName, input });
    }
    return { role: "assistant", content };
  });

/** Providers name finish reasons with one short word. Anything else is not logged. */
const finishCode = (reason: string | undefined) =>
  reason && /^[\w-]{1,40}$/.test(reason) ? reason : undefined;

const args = z.record(z.string(), z.json());

/** Bounds the side effects of any one model response, before its calls are run. */
const MAX_TOOL_CALLS = 32;
/** Steps whose tool calls cannot be run, and what the model is told was wrong with them. */
export const UNUSABLE = {
  malformed_tool_call: "its tool call could not be read.",
  unexpected_tool_call: "its tool call could not be read.",
  too_many_tool_calls: `it called more than ${MAX_TOOL_CALLS} tools at once.`,
};
/** Undefined: it failed for another reason, which asking again does not mend. */
export function unusable(error: unknown): keyof typeof UNUSABLE | undefined {
  const code = error instanceof AgentError ? error.diagnostic : undefined;
  return code && code in UNUSABLE ? (code as keyof typeof UNUSABLE) : undefined;
}

/** What a caller follows while the model writes. */
interface Listeners {
  onText?: (text: string) => Promise<void>;
  onFirstOutput?: () => void;
  /** A tool call as the model writes it, piece by piece. */
  onToolInput?: ((toolCallId: string, tool: string, delta: string) => Promise<void>) | undefined;
  /** A tool call the model has written in full, while the rest of its message may still come. */
  onToolCall?: ((toolCallId: string, tool: string, input: unknown) => Promise<void>) | undefined;
}

/** A single model step. Tools have schemas but no execute callback here. */
export async function request(
  options: ModelStepOptions,
  instructions: string,
  messages: ModelMessage[],
  usage: ModelUsage,
  maxOutputTokens: number,
  tools?: ToolSet,
  { onText, onFirstOutput, onToolInput, onToolCall }: Listeners = {},
) {
  options.signal?.throwIfAborted();
  const timestamp = Date.now();
  const step = options.modelMs?.push(0);
  const result = streamText({
    model: options.model,
    instructions,
    messages,
    tools,
    abortSignal: options.signal,
    maxRetries: 4,
    // Left out, not 0: with an onError, even 0 has the SDK hold every tool call back until it
    // is complete, and what is being written could not be shown.
    ...(!onText && { streamRetries: 2 }),
    reasoning: options.effort,
    maxOutputTokens,
    // Provider errors may include request headers, bodies and model input.
    onError: () => {},
  });
  const calls = new Map<string, string>();
  for await (const part of result.stream) {
    if (part.type === "abort") throw new AgentError("aborted", "The run was cancelled.");
    if (part.type === "error") {
      const error = part.error;
      if (error instanceof Error && getOverflowPatterns().some((re) => re.test(error.message))) {
        throw new ContextOverflow();
      }
      throw new AgentError("no_result", "The model request failed.", "model_request_failed");
    }
    if (
      onFirstOutput &&
      (part.type === "text-delta" ||
        part.type === "tool-call" ||
        part.type === "tool-input-delta" ||
        part.type === "reasoning-delta")
    ) {
      onFirstOutput();
      onFirstOutput = undefined;
    }
    if (onText && part.type === "text-delta") await onText(part.text);
    if (onToolInput && part.type === "tool-input-start") calls.set(part.id, part.toolName);
    if (onToolInput && part.type === "tool-input-delta")
      await onToolInput(part.id, calls.get(part.id) ?? "", part.delta);
    if (part.type === "tool-call") await onToolCall?.(part.toolCallId, part.toolName, part.input);
  }
  options.signal?.throwIfAborted();
  const reason = await result.finishReason;
  const finish = finishCode(await result.rawFinishReason);
  options.onFinish?.(finish);
  if (reason === "content-filter")
    throw new AgentError("refusal", "The model declined to continue.");
  // Gemini reports a tool call it could not write this way. The request itself worked.
  const malformed = reason === "error" && finish === "MALFORMED_FUNCTION_CALL";
  if (reason === "error" && !malformed)
    throw new AgentError("no_result", "The model request failed.", "model_request_failed", finish);
  const totals = await result.totalUsage;
  const input = totals.inputTokens ?? 0;
  const output = totals.outputTokens ?? 0;
  const cacheRead = totals.inputTokenDetails.cacheReadTokens ?? 0;
  usage.inputTokens += input;
  usage.outputTokens += output;
  usage.cachedInputTokens += cacheRead;
  if (malformed)
    throw new AgentError(
      "no_result",
      "The model sent a malformed tool call.",
      "malformed_tool_call",
      finish,
    );

  const response = await result.response;
  if (step) options.modelMs![step - 1] = Math.max(0, Date.now() - timestamp);
  const content: AssistantMessage["content"] = [];
  const ids = new Set<string>();
  for (const message of response.messages) {
    if (message.role !== "assistant") continue;
    if (typeof message.content === "string") {
      content.push({ type: "text", text: message.content });
      continue;
    }
    for (const part of message.content) {
      if (part.type === "text") content.push({ type: "text", text: part.text });
      if (part.type !== "tool-call") continue;
      if (!tools || part.providerExecuted || ids.has(part.toolCallId)) {
        throw new AgentError(
          "no_result",
          "Unexpected or duplicate model tool call.",
          "unexpected_tool_call",
        );
      }
      ids.add(part.toolCallId);
      if (ids.size > MAX_TOOL_CALLS)
        throw new AgentError(
          "no_result",
          "Too many tool calls in one model turn.",
          "too_many_tool_calls",
        );
      const parsed = args.safeParse(part.input);
      content.push({
        type: "toolCall",
        name: part.toolName,
        id: part.toolCallId,
        arguments: parsed.success ? parsed.data : {},
        ...(!parsed.success && { argumentsError: "Expected a JSON object." }),
      });
    }
  }
  // The AI SDK can generate its own error result for an unknown tool.
  // Pi owns dispatch and produces exactly one result per call below.
  if (tools) messages.push(...response.messages.filter((m) => m.role === "assistant"));
  const stopReason = reason === "length" ? "length" : ids.size ? "toolUse" : "stop";
  const message: AssistantMessage = {
    role: "assistant",
    content,
    timestamp,
    api: descriptor.api,
    provider: descriptor.provider,
    model: response.modelId,
    usage: {
      input: Math.max(0, input - cacheRead),
      output,
      cacheRead,
      cacheWrite: 0,
      totalTokens: input + output,
      cost: { ...cost, total: 0 },
    },
    stopReason,
  };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
  stream.push({ type: "done", reason: stopReason, message });
  return stream;
}
