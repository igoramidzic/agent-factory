/** What the job reads from its environment. Nothing else in it does. */

import { databaseUsers, envSchema, GITHUB_SCOPE, GITLAB_SCOPE, scopes } from "@af/core";
import { z } from "zod";

/** Named as the chat service names them, so that one `.env` does for both on one machine. */
const shared = envSchema.pick({
  DATABASE_URL: true,
  AF_DB_AUTH: true,
  AF_DB_HOST: true,
  AF_DB_USER: true,
  AF_DB_NAME: true,
  AF_SCM_GITLAB_URL: true,
  AF_MODEL_PROVIDER: true,
  ANTHROPIC_API_KEY: true,
  GOOGLE_GENERATIVE_AI_API_KEY: true,
  GOOGLE_VERTEX_PROJECT: true,
  GOOGLE_VERTEX_LOCATION: true,
  AF_CODEBASE_INDEX_DB_SCHEMA: true,
});

const schema = shared.extend({
  /**
   * What is read: comma-separated GitLab groups, with every project in them now and later, and
   * single projects. One that starts with ! is left out.
   */
  AF_CODEBASE_INDEX_GITLAB: scopes(GITLAB_SCOPE),
  /** An access token with the read_api and read_repository scopes, of a Reporter there. */
  AF_CODEBASE_INDEX_GITLAB_TOKEN: z.string().min(1).optional(),
  /** The same for GitHub owners and repositories, read with the GitHub CLI of this machine. */
  AF_CODEBASE_INDEX_GITHUB: scopes(GITHUB_SCOPE),
  /** Sums up each repository that changed. Empty: no model is called. */
  AF_CODEBASE_INDEX_MODEL: z.string().optional(),
  /** Comma-separated database users that may read the index, such as the one of the chats. */
  AF_CODEBASE_INDEX_READERS: databaseUsers,
  /**
   * Resets the index for one run: what was read before this time, such as 2026-03-01T12:00:00Z, is
   * forgotten and read again. A time, so that a run that is tried again keeps what the first try read.
   */
  AF_CODEBASE_INDEX_RESET_BEFORE: z.iso
    .datetime({ offset: true })
    .transform((time) => new Date(time))
    .optional(),
  /** Repositories that are read at the same time. */
  AF_CODEBASE_INDEX_MAX: z.coerce.number().int().min(1).max(32).default(4),
});

export type Settings = z.infer<typeof schema>;

export function loadSettings(source: Record<string, string | undefined> = process.env): Settings {
  const settings = schema.parse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")),
  );
  const { AF_CODEBASE_INDEX_GITLAB: gitlab, AF_CODEBASE_INDEX_GITHUB: github } = settings;
  if (!gitlab.names.length && !github.names.length)
    throw new Error("Set AF_CODEBASE_INDEX_GITLAB to the groups and projects to read.");
  if (gitlab.names.length && !settings.AF_CODEBASE_INDEX_GITLAB_TOKEN)
    throw new Error(
      "AF_CODEBASE_INDEX_GITLAB needs AF_CODEBASE_INDEX_GITLAB_TOKEN, an access token that can read it.",
    );
  return settings;
}
