/**
 * Model port. A provider-neutral shape for one tool-using model turn.
 *
 * The agent loop in ../agent owns the conversation and the tools; an adapter only
 * translates one request/response. Anthropic's Messages API and Gemini's
 * generateContent both map onto this directly (tool_use/functionCall,
 * tool_result/functionResponse).
 */

export type JsonSchema = Record<string, unknown>;

/**
 * The provider's own form of a block. An adapter that sees its own `raw` on the way
 * back sends that instead of rebuilding the block, so the history it replays is
 * byte-for-byte what the provider produced.
 */
export interface RawBlock {
  provider: string;
  data: unknown;
}

export type ContentBlock =
  | { type: "text"; text: string; raw?: RawBlock }
  | { type: "tool_call"; id: string; name: string; input: unknown; raw?: RawBlock }
  | { type: "tool_result"; toolCallId: string; content: string; isError?: boolean }
  /**
   * Provider-private content (for example reasoning blocks) that must be replayed
   * verbatim on the next request to the same provider. The loop never inspects it
   * and other providers drop it.
   */
  | { type: "opaque"; provider: string; data: unknown };

export interface ModelMessage {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema with `additionalProperties: false` and every property required. */
  inputSchema: JsonSchema;
}

export type Effort = "low" | "medium" | "high";

export interface ModelRequest {
  model: string;
  system: string;
  messages: ModelMessage[];
  tools: ToolSpec[];
  maxOutputTokens?: number;
  effort?: Effort;
  signal?: AbortSignal;
}

export type StopReason = "end" | "tool_calls" | "max_tokens" | "refusal" | "other";

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface ModelResponse {
  /** Echoed back as the assistant message, unmodified, on the next request. */
  content: ContentBlock[];
  stopReason: StopReason;
  usage: ModelUsage;
  /** The model that actually served the request. */
  model: string;
}

export interface ModelProvider {
  readonly id: string;
  generate(request: ModelRequest): Promise<ModelResponse>;
}
