/** Groups and repositories of a code host, as the settings of a service name them. */

import { z } from "zod";

export interface Scopes {
  names: string[];
  except: string[];
}

/** A GitLab group with everything in it, or one project. */
export const GITLAB_SCOPE = /^[\w.-]+(?:\/[\w.-]+)*$/;
/** A GitHub owner with every repository, or one of them. */
export const GITHUB_SCOPE = /^[\w-]+(?:\/[\w.-]+)?$/;

/** Comma-separated names. One that starts with ! is left out. A bad one would mean another. */
export const scopes = (name: RegExp) =>
  z
    .string()
    .default("")
    .transform((value, ctx): Scopes => {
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

const within = (names: string[], repository: string) =>
  names.some((name) => (repository.toLowerCase() + "/").startsWith(name.toLowerCase() + "/"));

/** Whether a repository or one of the groups it is in was left out. */
export const leftOut = ({ except }: Scopes, repository: string) => within(except, repository);

/** Whether a repository is one of those that are named, or in a group of them, and not left out. */
export const covered = (scopes: Scopes, repository: string) =>
  within(scopes.names, repository) && !leftOut(scopes, repository);

/** Comma-separated database users, for a setting. */
export const databaseUsers = z
  .string()
  .default("")
  .transform((users) =>
    users
      .split(",")
      .map((user) => user.trim())
      .filter(Boolean),
  );
