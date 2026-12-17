/**
 * Model port. The agent loop talks to models through the AI SDK, which
 * already speaks every major provider (Google, Vertex AI and
 * more). The only thing the core needs from the outside is a way to turn a
 * configured model name into one of the SDK's language models; which provider
 * packages exist, and their credentials and defaults, live in @af/models.
 */

import type { LanguageModel } from "ai";
import type { Effort } from "../domain";

export type { LanguageModel };

export type { Effort };

export interface ModelRegistry {
  /**
   * The model for a configured name such as `vertex:gemini-3-pro` or
   * `google:gemini-3-pro`. Throws for a name no provider serves.
   */
  languageModel(name: string): LanguageModel;
}
