/** Groups, subgroups and projects as one account sees them, for somebody who picks some of them. */

import type { HostBrowser, HostFolder } from "@af/core";
import { ScmError } from "./api";
import { groupFilter, type GitLabDirectoryOptions } from "./directory";
import { reader } from "./requests";

const PAGE = 100;
/** Of one group. Nobody goes through more than this by hand, and a search finds the rest. */
const MOST_PAGES = 10;
const FOUND = 30;

interface Group {
  full_path: string;
}
interface Project {
  path_with_namespace: string;
}

/** `groups`: only what is in these. Without any, all that the account is a member of. */
export function gitlabBrowser(options: GitLabDirectoryOptions): HostBrowser {
  const { groups = [] } = options;
  const allowed = groupFilter(groups);
  const isAllowed = (path: string) => allowed(path + "/");
  const id = encodeURIComponent;

  /** Undefined: there is no such list, or the account may not see it. */
  async function pages<T>(path: string, query: Record<string, string>, signal: AbortSignal) {
    const rows: T[] = [];
    for (let page = 1; page <= MOST_PAGES; page++) {
      const search = new URLSearchParams({ ...query, per_page: `${PAGE}`, page: `${page}` });
      const batch = await reader(options, signal).request<T[]>(
        "could not list groups and projects",
        "GET",
        `${path}?${search.toString()}`,
      );
      rows.push(...batch);
      if (batch.length < PAGE) return { rows, partial: false };
    }
    return { rows, partial: true };
  }
  const groupPaths = (rows: Group[]) => rows.map(({ full_path }) => full_path);
  const projectPaths = (rows: Project[]) =>
    rows.map(({ path_with_namespace }) => path_with_namespace);

  return {
    async open(group, signal) {
      if (group === null) {
        if (groups.length) return { groups: [...groups], repositories: [], partial: false };
        const mine = { all_available: "false", order_by: "path" };
        const top = await pages<Group>("/groups", { ...mine, top_level_only: "true" }, signal);
        if (top.rows.length)
          return { groups: groupPaths(top.rows), repositories: [], partial: top.partial };
        // A member of subgroups alone does not see the group above them on that list.
        const { rows, partial } = await pages<Group>("/groups", mine, signal);
        const paths = groupPaths(rows);
        const highest = paths.filter(
          (path) => !paths.some((other) => path.startsWith(other + "/")),
        );
        return { groups: highest, repositories: [], partial };
      }
      if (!isAllowed(group)) throw new ScmError(`${group} is not in the groups of this service.`);
      const order = { order_by: "path", sort: "asc" };
      const [subgroups, projects] = await Promise.all([
        pages<Group>(`/groups/${id(group)}/subgroups`, { ...order, all_available: "true" }, signal),
        pages<Project>(
          `/groups/${id(group)}/projects`,
          { ...order, archived: "false", simple: "true", with_shared: "false" },
          signal,
        ),
      ]);
      return {
        groups: groupPaths(subgroups.rows),
        repositories: projectPaths(projects.rows),
        partial: subgroups.partial || projects.partial,
      };
    },

    async find(text, signal) {
      const query = { search: text, per_page: `${FOUND}` };
      const ask = <T>(path: string, more: Record<string, string>) =>
        reader(options, signal).request<T[]>(
          "could not search groups and projects",
          "GET",
          `${path}?${new URLSearchParams({ ...query, ...more }).toString()}`,
        );
      const projects = { archived: "false", simple: "true", search_namespaces: "true" };
      const answers = await Promise.all(
        groups.length
          ? groups.map((group) =>
              Promise.all([
                ask<Group>(`/groups/${id(group)}/descendant_groups`, {}),
                ask<Project>(`/groups/${id(group)}/projects`, {
                  archived: "false",
                  simple: "true",
                  with_shared: "false",
                  include_subgroups: "true",
                }),
              ]),
            )
          : [
              Promise.all([
                ask<Group>("/groups", { all_available: "false" }),
                ask<Project>("/projects", { ...projects, membership: "true" }),
              ]),
            ],
      );
      const all = (paths: string[]) => [...new Set(paths)].sort();
      return {
        groups: all(answers.flatMap(([found]) => groupPaths(found))),
        repositories: all(answers.flatMap(([, found]) => projectPaths(found))),
        partial: answers.some((lists) => lists.some(({ length }) => length >= FOUND)),
      } satisfies HostFolder;
    },
  };
}
