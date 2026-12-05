/**
 * Model port. The agent loop talks to models through the Vercel AI SDK, which
 * already speaks every major provider (Anthropic, Google, OpenAI, Bedrock, Vertex
 * and more). The only thing the core needs from the outside is a way to turn a
 * configured model name into one of the SDK's language models; which provider
 * packages exist, and their credentials and defaults, are the worker's business.
 */

import type { LanguageModel } from "ai";

export type { LanguageModel };

export type Effort = "low" | "medium" | "high";

export interface ModelRegistry {
  /**
   * The model for a configured name such as `anthropic:claude-opus-5-5` or
   * `google:gemini-3-pro`. Throws for a name no provider serves.
   */
  languageModel(name: string): LanguageModel;
}
