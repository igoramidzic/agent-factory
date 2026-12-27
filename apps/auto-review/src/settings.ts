/** What the service reads from its environment. Nothing else in it does. */

import { envSchema } from "@af/core";
import { z } from "zod";
import type { ReviewScopes } from "./queue";

const count = (fallback: number) => z.coerce.number().int().positive().default(fallback);

/** Names of what is reviewed. A bad one would review something else, or nothing. */
const scopes = (name: RegExp) =>
  z
    .string()
    .default("")
    .transform((value, ctx): ReviewScopes => {
      const entries = value.split(/[\s,]+/).filter(Boolean);
      const wrong = entries.find((entry) => !name.test(entry.replace(/^!/, "")));
      if (wrong) ctx.addIssue({ code: "custom", message: `"${wrong}" is not a name or a path.` });
      const names = entries.filter((entry) => !entry.startsWith("!"));
      return {
        // What is named twice, or is in another one of them, is covered by that.
        names: names.filter(
          (entry, index) =>
            !names.some((other, at) =>
              entry.toLowerCase() === other.toLowerCase()
                ? at < index
                : entry.toLowerCase().startsWith(other.toLowerCase() + "/"),
            ),
        ),
        except: entries.flatMap((entry) => (entry.startsWith("!") ? [entry.slice(1)] : [])),
      };
    });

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
  LOG_LEVEL: true,
});

const schema = shared.extend({
  /** Where `GET /health` answers. A platform such as Cloud Run sets the port. 0: any free one. */
  AF_AUTO_REVIEW_HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(8090),
  /** The schema with this service's tables, apart from those of others. Made when it is missing. */
  AF_AUTO_REVIEW_DB_SCHEMA: z.string().default("auto_review"),
  /**
   * Whose merge requests are reviewed: comma-separated GitLab groups, with every project in them
   * now and later, and single projects. One that starts with ! is left out. Empty: none.
   */
  AF_AUTO_REVIEW_GITLAB: scopes(/^[\w.-]+(?:\/[\w.-]+)*$/),
  /** An access token with the api scope, of the account that comments. It is a Developer there. */
  AF_AUTO_REVIEW_GITLAB_TOKEN: z.string().min(1).optional(),
  /**
   * The same for pull requests: GitHub owners and single repositories. Read and written with the
   * GitHub CLI, as whoever is signed in to it on this machine.
   */
  AF_AUTO_REVIEW_GITHUB: scopes(/^[\w-]+(?:\/[\w.-]+)?$/),
  /** Defaults to AF_AUTHOR_MODEL. */
  AF_AUTO_REVIEW_MODEL: z.string().optional(),
  /** Reviews at the same time in one process. The others wait in line. */
  AF_AUTO_REVIEW_MAX: count(4),
});

export type Settings = z.infer<typeof schema>;

export function loadSettings(source: Record<string, string | undefined> = process.env): Settings {
  const settings = schema.parse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")),
  );
  if (settings.AF_AUTO_REVIEW_GITLAB.names.length && !settings.AF_AUTO_REVIEW_GITLAB_TOKEN)
    throw new Error(
      "AF_AUTO_REVIEW_GITLAB needs AF_AUTO_REVIEW_GITLAB_TOKEN, an access token of the account that writes the reviews.",
    );
  return settings;
}
