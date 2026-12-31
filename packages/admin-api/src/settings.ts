/** Where the parts have their tables, for whoever shows them. */

import { envSchema } from "@af/core";
import { z } from "zod";

/** Named as the services name them, so that one environment does for all. */
export const adminSettings = envSchema
  .pick({
    DATABASE_URL: true,
    AF_DB_AUTH: true,
    AF_DB_HOST: true,
    AF_DB_USER: true,
    AF_DB_NAME: true,
    AF_DB_SCHEMA: true,
    AF_CODEBASE_INDEX_DB_SCHEMA: true,
    AF_SCM_GITLAB_URL: true,
  })
  .extend({
    AF_AUTO_REVIEW_DB_SCHEMA: z.string().default("auto_review"),
    AF_CHAT_EVALUATOR_DB_SCHEMA: z.string().default("chat_evaluator"),
  });

export type AdminSettings = z.infer<typeof adminSettings>;
