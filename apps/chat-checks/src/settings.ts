/** What the runner reads from its environment. The chat service that it starts gets a part of it too. */

import { envSchema } from "@af/core";
import { z } from "zod";

/** Named as the chat service names them, so that one `.env` does for both on one machine. */
const schema = envSchema
  .pick({
    DATABASE_URL: true,
    AF_DB_AUTH: true,
    AF_DB_HOST: true,
    AF_DB_USER: true,
    AF_DB_NAME: true,
    AF_AVAILABLE_MODELS: true,
    AF_DEFAULT_MODEL: true,
    AF_AUTHOR_MODEL: true,
    AF_CHAT_SHELL: true,
    AF_SANDBOX_PROVIDER: true,
    AF_CHAT_WEB: true,
  })
  .extend({
    AF_CHAT_CHECKS_DB_SCHEMA: z.string().default("chat_checks"),
    /** Test chats that are held at the same time. Each has a chat service of its own. */
    AF_CHAT_CHECKS_MAX: z.coerce.number().int().min(1).max(16).default(4),
  });
export type Settings = z.infer<typeof schema>;

export const readSettings = (source: Record<string, string | undefined> = process.env): Settings =>
  schema.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));

/** The models that people can choose here. The first is the one that chats begin with. */
export function modelsOf(settings: Settings): string[] {
  const { AF_DEFAULT_MODEL: first, AF_AUTHOR_MODEL: author, AF_AVAILABLE_MODELS: all } = settings;
  return [...new Set([first ?? author, ...all])];
}
