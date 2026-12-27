/**
 * What an access token is and what it can reach: the account behind it, its
 * scopes, and the projects it is a member of. This is for showing a person why
 * their GitLab connection does or does not work; the SCM adapter does not use it.
 */

import { createGitLabApi, ScmError, type GitLabApiOptions } from "./api";

export interface GitLabAccount {
  /** GitLab's own id for the account: it stays when the username changes. */
  id: string;
  login: string;
  name: string;
  /** Null when GitLab does not share it with this token. */
  email: string | null;
}

export interface GitLabTokenInfo {
  name: string;
  scopes: string[];
  /** ISO date, or null for a token that does not expire. */
  expiresAt: string | null;
}

export type GitLabRole =
  "none" | "minimal" | "guest" | "planner" | "reporter" | "developer" | "maintainer" | "owner";

export interface GitLabProject {
  id?: number;
  /** `group/subgroup/name`: what goes into the catalog as the slug. */
  path: string;
  description: string;
  /** Null for an empty project. */
  defaultBranch: string | null;
  url: string;
  role: GitLabRole;
  /** Developer or higher: may push branches and open merge requests. */
  canPush: boolean;
  archived: boolean;
}

export interface GitLabDirectory {
  readonly url: string;
  whoami(): Promise<GitLabAccount>;
  /** Null where the instance does not say (an old GitLab, or not a personal token). */
  tokenInfo(): Promise<GitLabTokenInfo | null>;
  /** Null when there is no such project, or the token cannot see it. */
  getProject(path: string, options?: { verifyDeveloper?: boolean }): Promise<GitLabProject | null>;
  /** Default to recent memberships. An afterId (including zero) requests stable ID order. */
  listProjects(options?: {
    search?: string;
    limit?: number;
    afterId?: number;
    scope?: "member" | "all";
  }): Promise<GitLabProject[]>;
}

export interface GitLabDirectoryOptions extends GitLabApiOptions {
  /** List only projects under these group paths, subgroups included. Empty: all of them. */
  groups?: readonly string[];
}

const DEVELOPER = 30;
/** GitLab's largest page, and how many of them one listing may read to find a group's projects. */
const PAGE = 100;
const MAX_PAGES = 10;

function roleOf(level: number): GitLabRole {
  if (level >= 50) return "owner";
  if (level >= 40) return "maintainer";
  if (level >= DEVELOPER) return "developer";
  if (level >= 20) return "reporter";
  if (level >= 15) return "planner";
  if (level >= 10) return "guest";
  if (level >= 5) return "minimal";
  return "none";
}

interface ProjectPayload {
  id?: number;
  path_with_namespace: string;
  description?: string | null;
  default_branch?: string | null;
  web_url: string;
  archived?: boolean;
  permissions?: {
    project_access?: { access_level: number } | null;
    group_access?: { access_level: number } | null;
  };
}

function toProject(project: ProjectPayload): GitLabProject {
  const level = Math.max(
    project.permissions?.project_access?.access_level ?? 0,
    project.permissions?.group_access?.access_level ?? 0,
  );
  return {
    id: project.id,
    path: project.path_with_namespace,
    description: project.description ?? "",
    defaultBranch: project.default_branch ?? null,
    url: project.web_url,
    role: roleOf(level),
    canPush: level >= DEVELOPER && project.archived !== true,
    archived: project.archived === true,
  };
}

/** Whether a project is in one of these groups. Without any, all of them are. */
export function groupFilter(groups: readonly string[] = []) {
  const starts = groups.map((group) => group.toLowerCase() + "/");
  return (path: string) =>
    !starts.length || starts.some((start) => path.toLowerCase().startsWith(start));
}

export function createGitLabDirectory(options: GitLabDirectoryOptions): GitLabDirectory {
  const groups = (options.groups ?? []).map((group) => group.toLowerCase());
  const inGroups = groupFilter(groups);
  const api = createGitLabApi(options);
  function developerProjects(query: URLSearchParams) {
    const pushable = new URLSearchParams(query);
    pushable.set("min_access_level", String(DEVELOPER));
    return api.request<ProjectPayload[]>(
      "could not check GitLab project access",
      "GET",
      `/projects?${pushable.toString()}`,
    );
  }
  return {
    url: api.instance,

    async whoami() {
      const user = await api.request<{
        id?: number;
        username: string;
        name?: string;
        email?: string | null;
      }>("could not say whose token this is", "GET", "/user");
      return {
        id: String(user.id ?? user.username),
        login: user.username,
        name: user.name ?? user.username,
        email: user.email || null,
      };
    },

    async tokenInfo() {
      try {
        const token = await api.request<{
          name?: string;
          scopes?: string[];
          expires_at?: string | null;
        }>("could not read the token", "GET", "/personal_access_tokens/self");
        return {
          name: token.name ?? "",
          scopes: token.scopes ?? [],
          expiresAt: token.expires_at ?? null,
        };
      } catch (error) {
        if (error instanceof ScmError && error.status !== undefined && error.status !== 401) {
          return null;
        }
        throw error;
      }
    },

    async listProjects({ search, limit = 50, afterId, scope = "member" } = {}) {
      const wanted = Math.max(1, Math.min(limit, PAGE));
      const query = new URLSearchParams({
        ...(scope === "member" && { membership: "true" }),
        order_by: afterId === undefined ? "last_activity_at" : "id",
        sort: afterId === undefined ? "desc" : "asc",
        per_page: String(groups.length > 0 ? PAGE : wanted),
      });
      // Both queries must start at the same ID, even if their page sizes differ.
      if (afterId) query.set("id_after", String(afterId));
      // With nothing typed, one group's own name keeps GitLab from sending every other project.
      const term = search?.trim() || (groups.length === 1 && groups[0]?.split("/").at(-1));
      if (term) {
        query.set("search", term);
        // Match the group part of the path too, not only the project's own name.
        query.set("search_namespaces", "true");
      }
      // The `permissions` on a project say what the account was granted directly, on
      // the project or its group. Access that comes another way (a group invited to
      // the project, an ancestor group) is not in them, so GitLab is also asked
      // which of these projects the account has Developer access to, all told.
      const effective = new Set<string>();
      const found: GitLabProject[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        if (page > 1) query.set("page", String(page));
        const [projects, developer] = await Promise.all([
          api.request<ProjectPayload[]>(
            "could not list projects",
            "GET",
            `/projects?${query.toString()}`,
          ),
          developerProjects(query).catch(() => [] as ProjectPayload[]),
        ]);
        // The second list is a subset in the same order, so a project on this page is
        // on this page of it or an earlier one.
        for (const project of developer) effective.add(project.path_with_namespace);
        for (const payload of projects) {
          const project = toProject(payload);
          if (!inGroups(project.path)) continue;
          found.push(
            project.canPush || project.archived || !effective.has(project.path)
              ? project
              : { ...project, role: "developer", canPush: true },
          );
        }
        // GitLab cannot filter by group here, so a page can hold few or none of them.
        if (groups.length === 0 || found.length >= wanted || projects.length < PAGE)
          return found.slice(0, wanted);
      }
      // A short list would read as the whole list.
      throw new ScmError(
        `Too many GitLab projects match outside ${groups.join(", ")}. Narrow the search.`,
      );
    },

    async getProject(path, { verifyDeveloper = false } = {}) {
      let payload: ProjectPayload;
      try {
        payload = await api.request<ProjectPayload>(
          `could not read ${path}`,
          "GET",
          `/projects/${encodeURIComponent(path)}`,
        );
      } catch (error) {
        if (error instanceof ScmError && error.status === 404) return null;
        throw error;
      }
      const project = toProject(payload);
      if (!verifyDeveloper || project.canPush || project.archived || !project.defaultBranch)
        return project;

      // Use the same effective access check as the picker, restricted to this
      // one ID. Both GitLab bounds are exclusive. Verify the response as well.
      const { id } = payload;
      if (id === undefined || !Number.isSafeInteger(id) || id <= 0 || project.path !== path)
        return project;
      const matches = await developerProjects(
        new URLSearchParams({
          membership: "true",
          id_after: String(id - 1),
          id_before: String(id + 1),
          per_page: "1",
        }),
      );
      if (
        !matches.some(
          (entry) => entry.id === id && entry.path_with_namespace === path && !entry.archived,
        )
      )
        return project;
      return { ...project, role: "developer", canPush: true };
    },
  };
}
