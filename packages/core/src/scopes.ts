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

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
/** Whether a path is this group or repository, or in it. */
const inside = (path: string, name: string) =>
  (path.toLowerCase() + "/").startsWith(name.toLowerCase() + "/");

/** The longest of these names that a path is in, or is. -1: none of them. */
const closest = (names: string[], path: string) =>
  Math.max(-1, ...names.filter((name) => inside(path, name)).map(({ length }) => length));

/** Whether a repository or one of the groups it is in was left out, and nothing closer to it named. */
export const leftOut = ({ names, except }: Scopes, repository: string) => {
  const out = closest(except, repository);
  return out >= 0 && out >= closest(names, repository);
};

/** Whether a repository is one of those that are named, or in a group of them, and not left out. */
export const covered = (scopes: Scopes, repository: string) =>
  closest(scopes.names, repository) > closest(scopes.except, repository);

/** Takes out the names that change nothing, because of a group that they are in. */
function simplest({ names, except }: Scopes): Scopes {
  const once = (list: string[]) =>
    list.filter((name, index) => list.findIndex((other) => same(name, other)) === index);
  const [named, out] = [once(names), once(except)];
  const others = (list: string[], name: string) => list.filter((other) => !same(name, other));
  return {
    names: named.filter((name) => !covered({ names: others(named, name), except: out }, name)),
    except: out,
  };
}

/** The names that lists are asked for. What is in another one is on the list of that. */
export const listedNames = ({ names }: Scopes) =>
  names.filter((name) => !names.some((other) => !same(name, other) && inside(name, other)));

/** How much of a group is covered. A repository is covered, or it is not. */
export function coverage(scopes: Scopes, path: string): "all" | "some" | "none" {
  const within = (names: string[]) => names.some((name) => !same(name, path) && inside(name, path));
  if (covered(scopes, path)) return within(scopes.except) ? "some" : "all";
  return within(scopes.names) ? "some" : "none";
}

/** Covers a group or a repository with all that is in it, or leaves it out. */
export function withCoverage(scopes: Scopes, path: string, wanted: boolean): Scopes {
  const outside = (names: string[]) => names.filter((name) => !inside(name, path));
  const rest = { names: outside(scopes.names), except: outside(scopes.except) };
  if (covered(rest, path) === wanted) return rest;
  return wanted
    ? { ...rest, names: [...rest.names, path] }
    : { ...rest, except: [...rest.except, path] };
}

/** Comma-separated names. One that starts with ! is left out. A bad one would mean another. */
export const scopes = (name: RegExp) =>
  z
    .string()
    .default("")
    .transform((value, ctx): Scopes => {
      const entries = value.split(/[\s,]+/).filter(Boolean);
      const wrong = entries.find((entry) => !name.test(entry.replace(/^!/, "")));
      if (wrong) ctx.addIssue({ code: "custom", message: `"${wrong}" is not a name or a path.` });
      return simplest({
        names: entries.filter((entry) => !entry.startsWith("!")),
        except: entries.flatMap((entry) => (entry.startsWith("!") ? [entry.slice(1)] : [])),
      });
    });

/** Which repositories a service works on, on each code host. */
export interface RepositoryChoice {
  gitlab: Scopes;
  github: Scopes;
}

/** Far more than anybody picks by hand. */
const MOST_NAMES = 2000;
const chosenNames = (name: RegExp) =>
  z.array(z.string().max(500).regex(name, "This is not a name or a path.")).max(MOST_NAMES);
const chosenScopes = (name: RegExp) =>
  z.strictObject({ names: chosenNames(name), except: chosenNames(name) }).transform(simplest);

/** A choice from somewhere else, such as a page or the database. */
export const repositoryChoice = z.strictObject({
  gitlab: chosenScopes(GITLAB_SCOPE),
  github: chosenScopes(GITHUB_SCOPE),
});

export const namesNothing = ({ gitlab, github }: RepositoryChoice) =>
  !gitlab.names.length && !github.names.length;

/** What a group of a code host has in it, as paths. */
export interface HostFolder {
  groups: string[];
  repositories: string[];
  /** There is more than this. */
  partial: boolean;
}

/** Looks around on a code host with the access of one account. */
export interface HostBrowser {
  /** What is directly in a group. Null: the groups at the top. */
  open(group: string | null, signal: AbortSignal): Promise<HostFolder>;
  /** Groups and repositories with this text in their path. */
  find(text: string, signal: AbortSignal): Promise<HostFolder>;
}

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
