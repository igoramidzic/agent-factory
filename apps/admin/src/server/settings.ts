/** What the admin app reads from its environment. Only the job's own settings are read elsewhere. */

import { envSchema } from "@af/core";
import { z } from "zod";

/** Named as the other services name them, so that one `.env` does for all on one machine. */
const shared = envSchema.pick({
  DATABASE_URL: true,
  AF_DB_AUTH: true,
  AF_DB_HOST: true,
  AF_DB_USER: true,
  AF_DB_NAME: true,
  AF_DB_SCHEMA: true,
  AF_CODEBASE_INDEX_DB_SCHEMA: true,
  AF_SCM_GITLAB_URL: true,
  LOG_LEVEL: true,
});

const schema = shared.extend({
  AF_AUTO_REVIEW_DB_SCHEMA: z.string().default("auto_review"),
  /** Nobody signs in yet, so whoever reaches this address sees everything. */
  AF_ADMIN_HOST: z.string().default("127.0.0.1"),
  /** 0: any free one. */
  AF_ADMIN_PORT: z.coerce.number().int().min(0).max(65535).default(8100),
  /** The address that people open, if it is not one of this machine's own names. */
  AF_ADMIN_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** The database of the dev environment, for `--on-dev`. */
  AF_ADMIN_DEV_DATABASE_URL: z.string().optional(),
  /** Where the chats have their tables there, if not in `public`. */
  AF_ADMIN_DEV_DB_SCHEMA: z.string().optional(),
});

export type Settings = z.infer<typeof schema> & {
  /** Shows the dev environment, which this machine only looks at. */
  onDev?: boolean;
};

export const loadSettings = (source: Record<string, string | undefined> = process.env): Settings =>
  schema.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));

/**
 * The same settings with the database of the dev environment in place of this machine's own.
 * Undefined: they do not say where that is.
 */
export function onDev(settings: Settings): Settings | undefined {
  const { AF_ADMIN_DEV_DATABASE_URL: url, AF_ADMIN_DEV_DB_SCHEMA: schema } = settings;
  if (!url) return;
  return {
    ...settings,
    DATABASE_URL: url,
    // How this machine signs in to its own database says nothing about the other one.
    AF_DB_AUTH: "password",
    AF_DB_HOST: undefined,
    AF_DB_USER: undefined,
    AF_DB_NAME: undefined,
    AF_DB_SCHEMA: schema,
    onDev: true,
  };
}
