/** What the job reads from its environment. Nothing else in it does. */

import {
  databaseUsers,
  envSchema,
  GITHUB_SCOPE,
  GITLAB_SCOPE,
  namesNothing,
  scopes,
  type RepositoryChoice,
} from "@af/core";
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
  AF_BRAINTRUST_PROJECT: true,
  AF_BRAINTRUST_CONTENT: true,
  BRAINTRUST_API_KEY: true,
  BRAINTRUST_API_URL: true,
  BRAINTRUST_ORG_NAME: true,
});

const schema = shared.extend({
  /**
   * What is read, unless somebody picked something else in the admin app: comma-separated GitLab
   * groups, with every project in them now and later, and single projects. One that starts with !
   * is left out.
   */
  AF_CODEBASE_INDEX_GITLAB: scopes(GITLAB_SCOPE),
  /** An access token with the read_api and read_repository scopes, of a Reporter there. */
  AF_CODEBASE_INDEX_GITLAB_TOKEN: z.string().min(1).optional(),
  /** The same for GitHub owners and repositories, read with the GitHub CLI of this machine. */
  AF_CODEBASE_INDEX_GITHUB: scopes(GITHUB_SCOPE),
  /** Sums up each repository that changed. Empty: no model is called. */
  AF_CODEBASE_INDEX_MODEL: z.string().optional(),
  /**
   * Comma-separated database users that may read the index and pick in the admin app what it reads,
   * such as the one of the chats.
   */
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
  return schema.parse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")),
  );
}

/** What the settings name. */
export const namedIn = (settings: Settings): RepositoryChoice => ({
  gitlab: settings.AF_CODEBASE_INDEX_GITLAB,
  github: settings.AF_CODEBASE_INDEX_GITHUB,
});

/** Ends a run that could read nothing, before it touches the index. */
export function checkChoice(
  choice: RepositoryChoice,
  { AF_CODEBASE_INDEX_GITLAB_TOKEN: token }: Settings,
): void {
  if (namesNothing(choice))
    throw new Error(
      "Nothing is chosen to be read. Pick groups and repositories in the admin app, or set AF_CODEBASE_INDEX_GITLAB.",
    );
  if (choice.gitlab.names.length && !token)
    throw new Error(
      "Reading from GitLab needs AF_CODEBASE_INDEX_GITLAB_TOKEN, an access token that can read what is chosen.",
    );
}
