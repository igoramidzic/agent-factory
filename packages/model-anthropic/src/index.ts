/**
 * Anthropic adapter for the model port.
 *
 * Request shape, per the current Messages API:
 *  - streaming with `finalMessage()`, so long turns do not hit HTTP timeouts;
 *  - adaptive thinking (the default; these models reject an explicit budget) with
 *    depth set through `output_config.effort`;
 *  - `tool_choice` left on auto: current models reject forced tool use, so the
 *    agent loop steers through the prompt and checks that a call was made;
 *  - strict tools, so tool input always matches its schema;
 *  - automatic prompt caching: the loop's history is append-only, which is exactly
 *    the prefix-stable shape caching needs;
 *  - optional server-side refusal fallback.
 */

import Anthropic from "@anthropic-ai/sdk";
import type {
  ContentBlock,
  JsonSchema,
  ModelMessage,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  StopReason,
} from "@af/core";

type BetaMessage = Anthropic.Beta.BetaMessage;
type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type StreamParams = Parameters<Anthropic["beta"]["messages"]["stream"]>[0];

const PROVIDER = "anthropic";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;
const MAX_MALFORMED_RETRIES = 2;

/** The part of the SDK client this adapter uses; lets tests inject a fake. */
export interface MessagesClient {
  beta: {
    messages: {
      stream(
        params: StreamParams,
        options?: { signal?: AbortSignal },
      ): { finalMessage(): Promise<BetaMessage> };
    };
  };
}

export interface AnthropicModelOptions {
  /** Falls back to the SDK's own resolution (ANTHROPIC_API_KEY and friends). */
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  /**
   * When a safety classifier declines a request, let the API re-run it on its
   * default fallback model inside the same call. On by default.
   */
  refusalFallback?: boolean;
  maxOutputTokens?: number;
  client?: MessagesClient;
}

/** Strict tool schemas reject these keywords; validation of them stays client-side. */
const UNSUPPORTED_KEYWORDS = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "default",
]);

export function toStrictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toStrictSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    // Property names are data, not keywords: keep every one of them.
    result[key] =
      key === "properties" && value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([name, sub]) => [name, toStrictSchema(sub)]),
          )
        : toStrictSchema(value);
  }
  return result;
}

function toBlockParam(block: ContentBlock): BetaContentBlockParam | null {
  switch (block.type) {
    case "text":
      if (block.raw?.provider === PROVIDER) return block.raw.data as BetaContentBlockParam;
      return { type: "text", text: block.text };
    case "tool_call":
      if (block.raw?.provider === PROVIDER) return block.raw.data as BetaContentBlockParam;
      return { type: "tool_use", id: block.id, name: block.name, input: block.input };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.toolCallId,
        content: block.content,
        ...(block.isError ? { is_error: true } : {}),
      };
    case "opaque":
      // Reasoning and other private blocks only mean something to their own provider.
      return block.provider === PROVIDER ? (block.data as BetaContentBlockParam) : null;
  }
}

export function toMessageParams(messages: readonly ModelMessage[]): BetaMessageParam[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content.flatMap((block) => {
      const param = toBlockParam(block);
      return param ? [param] : [];
    }),
  }));
}

export function fromResponseContent(content: BetaMessage["content"]): ContentBlock[] {
  return content.map((block): ContentBlock => {
    const raw = { provider: PROVIDER, data: block };
    if (block.type === "text") return { type: "text", text: block.text, raw };
    if (block.type === "tool_use") {
      return { type: "tool_call", id: block.id, name: block.name, input: block.input, raw };
    }
    return { type: "opaque", provider: PROVIDER, data: block };
  });
}

function toStopReason(reason: BetaMessage["stop_reason"]): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

export function buildParams(
  request: ModelRequest,
  options: { refusalFallback: boolean; maxOutputTokens: number },
): StreamParams {
  return {
    model: request.model,
    max_tokens: request.maxOutputTokens ?? options.maxOutputTokens,
    system: request.system,
    messages: toMessageParams(request.messages),
    tools: request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: toStrictSchema(tool.inputSchema) as JsonSchema & { type: "object" },
      strict: true,
      // Large inputs (file bodies) stream as generated instead of after a silent
      // buffer. The loop validates every input against its schema before use.
      eager_input_streaming: true,
    })),
    cache_control: { type: "ephemeral" },
    ...(request.effort ? { output_config: { effort: request.effort } } : {}),
    ...(options.refusalFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
  };
}

export function createAnthropicModel(options: AnthropicModelOptions = {}): ModelProvider {
  const client: MessagesClient =
    options.client ??
    new Anthropic({
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      maxRetries: 4,
    });
  const settings = {
    refusalFallback: options.refusalFallback ?? true,
    maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  };

  return {
    id: PROVIDER,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const params = buildParams(request, settings);
      let message: BetaMessage | undefined;
      for (let attempt = 0; message === undefined; attempt++) {
        try {
          message = await client.beta.messages
            .stream(params, request.signal ? { signal: request.signal } : undefined)
            .finalMessage();
        } catch (error) {
          // With eager input streaming, a tool input the SDK cannot parse at all (or a
          // connection dropped mid-stream) surfaces here as a non-API error. Re-issue
          // the turn a bounded number of times; real API errors go straight up.
          if (error instanceof Anthropic.APIError || attempt >= MAX_MALFORMED_RETRIES) throw error;
        }
      }

      const usage = message.usage;
      const cached = usage.cache_read_input_tokens ?? 0;
      return {
        content: fromResponseContent(message.content),
        stopReason: toStopReason(message.stop_reason),
        usage: {
          inputTokens: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0),
          outputTokens: usage.output_tokens,
          cachedInputTokens: cached,
        },
        model: message.model,
      };
    },
  };
}
