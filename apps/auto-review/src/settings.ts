/** What the service reads from its environment. Nothing else in it does. */

import { databaseUsers, envSchema, GITHUB_SCOPE, GITLAB_SCOPE, scopes } from "@af/core";
import { z } from "zod";

const count = (fallback: number) => z.coerce.number().int().positive().default(fallback);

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
  AF_AUTHOR_MODEL: true,
  AF_MODEL_EFFORT: true,
  AF_BRAINTRUST_PROJECT: true,
  AF_BRAINTRUST_CONTENT: true,
  BRAINTRUST_API_KEY: true,
  BRAINTRUST_API_URL: true,
  BRAINTRUST_ORG_NAME: true,
  LOG_LEVEL: true,
});

const schema = shared.extend({
  /** Where `GET /health` answers. A platform such as Cloud Run sets the port. 0: any free one. */
  AF_AUTO_REVIEW_HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(8090),
  /** The schema with this service's tables, apart from those of others. Made when it is missing. */
  AF_AUTO_REVIEW_DB_SCHEMA: z.string().default("auto_review"),
  /**
   * Comma-separated database users that may read them and pick in the admin app what is reviewed,
   * such as the one that this app uses. With AF_AUTO_REVIEW_EVALUATIONS they may also start
   * evaluations, which are rows in there.
   */
  AF_AUTO_REVIEW_READERS: databaseUsers,
  /**
   * Whose merge requests are reviewed, unless somebody picked something else in the admin app:
   * comma-separated GitLab groups, with every project in them now and later, and single projects.
   * One that starts with ! is left out. Empty: none.
   */
  AF_AUTO_REVIEW_GITLAB: scopes(GITLAB_SCOPE),
  /** An access token with the api scope, of the account that comments. It is a Developer there. */
  AF_AUTO_REVIEW_GITLAB_TOKEN: z.string().min(1).optional(),
  /**
   * The same for pull requests: GitHub owners and single repositories. Read and written with the
   * GitHub CLI, as whoever is signed in to it on this machine.
   */
  AF_AUTO_REVIEW_GITHUB: scopes(GITHUB_SCOPE),
  /** Defaults to AF_AUTHOR_MODEL. */
  AF_AUTO_REVIEW_MODEL: z.string().optional(),
  /** Reviews at the same time in one process. The others wait in line. */
  AF_AUTO_REVIEW_MAX: count(4),
  /**
   * Trials of evaluations at the same time in one process, besides the reviews. They cost as much
   * as reviews, and anybody who may use the admin app can start them. 0: none.
   */
  AF_AUTO_REVIEW_EVALUATIONS: z.coerce.number().int().min(0).max(100).default(0),
  /**
   * How many of those may use Claude Code at the same time, on one machine. They share the limits of
   * a person's plan with everything else that this person does with it.
   */
  AF_CLAUDE_CODE_MAX: count(32),
});

export type Settings = z.infer<typeof schema>;

type Source = Record<string, string | undefined>;

/** Without a look at whether they are enough to review requests. */
export const readSettings = (source: Source = process.env): Settings =>
  schema.parse({
    // Its name before. Deployments may still have it.
    AF_AUTO_REVIEW_EVALUATIONS: source["AF_AUTO_REVIEW_EXPERIMENTS"] || undefined,
    ...Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")),
  });

export function loadSettings(source: Source = process.env): Settings {
  const settings = readSettings(source);
  if (settings.AF_AUTO_REVIEW_GITLAB.names.length && !settings.AF_AUTO_REVIEW_GITLAB_TOKEN)
    throw new Error(
      "AF_AUTO_REVIEW_GITLAB needs AF_AUTO_REVIEW_GITLAB_TOKEN, an access token of the account that writes the reviews.",
    );
  return settings;
}

/** The model that reviews requests. */
export const reviewModel = (settings: Settings): string =>
  settings.AF_AUTO_REVIEW_MODEL ?? settings.AF_AUTHOR_MODEL;
