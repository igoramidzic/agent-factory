/** What the runner reads from its environment. The chat service that it starts gets a part of it too. */

import { envSchema } from "@af/core";
import { CLAUDE_CODE } from "@af/core/model-name";
import { z } from "zod";

/** Named as the chat service names them, so that one `.env` does for both on one machine. */
const schema = envSchema
  .pick({
    DATABASE_URL: true,
    AF_DB_AUTH: true,
    AF_DB_HOST: true,
    AF_DB_USER: true,
    AF_DB_NAME: true,
    AF_MODEL_PROVIDER: true,
    ANTHROPIC_API_KEY: true,
    GOOGLE_GENERATIVE_AI_API_KEY: true,
    GOOGLE_VERTEX_PROJECT: true,
    GOOGLE_VERTEX_LOCATION: true,
    AF_BRAINTRUST_PROJECT: true,
    AF_BRAINTRUST_CONTENT: true,
    BRAINTRUST_API_KEY: true,
    BRAINTRUST_API_URL: true,
    BRAINTRUST_ORG_NAME: true,
    AF_AVAILABLE_MODELS: true,
    AF_DEFAULT_MODEL: true,
    AF_AUTHOR_MODEL: true,
    AF_CHAT_SHELL: true,
    AF_SANDBOX_PROVIDER: true,
    AF_CHAT_WEB: true,
    AF_CHAT_WEB_PROXY: true,
  })
  .extend({
    AF_CHAT_EVALUATOR_DB_SCHEMA: z.string().default("chat_evaluator"),
    /** Test chats that are held at the same time. Each has a chat service of its own. */
    AF_CHAT_EVALUATOR_MAX: z.coerce.number().int().min(1).max(16).default(4),
    /** Models of the Claude Code on this machine. Nothing but evaluations can use them. */
    AF_CLAUDE_CODE_MODELS: envSchema.shape.AF_AVAILABLE_MODELS,
  });
export type Settings = z.infer<typeof schema>;

export const readSettings = (source: Record<string, string | undefined> = process.env): Settings =>
  schema.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));

/** The models that people can choose here. The first is the one that chats begin with. */
export function modelsOf(settings: Settings): string[] {
  const { AF_DEFAULT_MODEL: first, AF_AUTHOR_MODEL: author, AF_AVAILABLE_MODELS: all } = settings;
  const claude = settings.AF_CLAUDE_CODE_MODELS.map((name) => CLAUDE_CODE + name);
  return [...new Set([first ?? author, ...all, ...claude])];
}
