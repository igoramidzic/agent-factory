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
});

export type Settings = z.infer<typeof schema>;

export const loadSettings = (source: Record<string, string | undefined> = process.env): Settings =>
  schema.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));
