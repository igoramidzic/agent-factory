/** What the admin app reads from its environment on one machine. Only the job's own settings are read elsewhere. */

import { adminSettings } from "@af/admin-api";
import { envSchema } from "@af/core";
import { z } from "zod";

const schema = adminSettings.extend({
  LOG_LEVEL: envSchema.shape.LOG_LEVEL,
  /** Nobody signs in here, so whoever reaches this address sees everything. */
  AF_ADMIN_HOST: z.string().default("127.0.0.1"),
  /** 0: any free one. */
  AF_ADMIN_PORT: z.coerce.number().int().min(0).max(65535).default(8100),
  /** The address that people open, if it is not one of this machine's own names. */
  AF_ADMIN_URL: z.url({ protocol: /^https?$/ }).optional(),
});

export type Settings = z.infer<typeof schema>;

/** An empty one counts as not set. */
export const loadSettings = (source: Record<string, string | undefined> = process.env): Settings =>
  schema.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));
