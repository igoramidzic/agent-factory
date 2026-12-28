/** Where the repositories are: what a host lists, and how git gets to one of them. */

import { setTimeout as sleep } from "node:timers/promises";
import type { ListedRepository, Provider } from "@af/codebase-index";
import { RepositoryError, type Scopes } from "@af/core";
import { githubProject, githubQuery } from "@af/scm-git";
import {
  gitAuthEnv,
  gitlabReader,
  projectPath,
  ScmError,
  type GitLabApiOptions,
} from "@af/scm-gitlab";

/** What git needs to fetch a repository. The credential is in the environment alone. */
export interface Remote {
  url: string;
  env: Record<string, string>;
}

/** An archived one is listed too: it shows that the account may read what goes by this name. */
export interface HostedProject extends ListedRepository {
  archived: boolean;
}

export interface RepositoryHost {
  provider: Provider;
  scopes: Scopes;
  /** All repositories of a group whose code can be read, or a single one, a page at a time. */
  list(name: string, signal: AbortSignal): AsyncIterable<HostedProject[]>;
  remote(slug: string): Remote;
}

const WAITS_MS = [1000, 2000];
/** Asks again when the host was away for a moment. What it refuses, it would refuse again. */
async function patiently<T>(
  ask: () => Promise<T>,
  wasAway: (error: unknown) => boolean,
  signal: AbortSignal,
): Promise<T> {
  for (const wait of WAITS_MS)
    try {
      return await ask();
    } catch (error) {
      if (signal.aborted || !wasAway(error)) throw error;
      await sleep(wait, undefined, { signal });
    }
  return ask();
}

interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (T | null)[];
}
/** Follows a list to its end. A null list is one that the account cannot see. */
async function* pages<T>(read: (after: string | null) => Promise<Page<T> | null | undefined>) {
  let after: string | null = null;
  do {
    const page: Page<T> | null | undefined = await read(after);
    if (!page) return;
    yield page.nodes.filter((node) => node !== null);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
}

const PROJECT = `id fullPath description topics archived
  repository { rootRef empty tree { lastCommit { sha } } }`;
const GROUP = `query($name: ID!, $after: String) {
  group(fullPath: $name) {
    projects(includeSubgroups: true, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PROJECT} }
    }
  }
}`;
const SINGLE = `query($name: ID!) { project(fullPath: $name) { ${PROJECT} } }`;

interface GitLabProject {
  id: string;
  fullPath: string;
  description: string | null;
  topics: string[] | null;
  archived: boolean;
  /** Null when the account cannot read the code. */
  repository: {
    rootRef: string | null;
    empty: boolean;
    tree: { lastCommit: { sha: string } | null } | null;
  } | null;
}

function gitlabRepository(project: GitLabProject): HostedProject[] {
  if (!project.repository) return [];
  return [
    {
      provider: "gitlab",
      // "gid://gitlab/Project/42"
      hostId: project.id.slice(project.id.lastIndexOf("/") + 1),
      slug: project.fullPath,
      description: project.description ?? "",
      topics: project.topics ?? [],
      branch: project.repository.rootRef,
      head: project.repository.tree?.lastCommit?.sha ?? null,
      archived: project.archived,
    },
  ];
}

export function gitlabRepositories(options: GitLabApiOptions, scopes: Scopes): RepositoryHost {
  const instance = options.url.replace(/\/+$/, "");
  async function ask<T>(query: string, variables: object, signal: AbortSignal) {
    type Reply = { data?: T; errors?: { message: string }[] };
    const api = gitlabReader(options, signal);
    const body = { query, variables };
    const { data, errors } = await patiently(
      () => api.request<Reply>("could not list repositories", "POST", "/graphql", body),
      (error) => error instanceof ScmError && (error.status ?? 500) >= 500,
      signal,
    ).catch((cause: unknown) => {
      if (!(cause instanceof ScmError && (cause.status === 401 || cause.status === 403)))
        throw cause;
      throw new Error(
        "GitLab refuses AF_CODEBASE_INDEX_GITLAB_TOKEN. It must be valid and have the scopes read_api and read_repository.",
        { cause },
      );
    });
    // Half an answer would pass for a list of fewer repositories.
    if (!data || errors?.length) throw new Error(errors?.[0]?.message ?? "GitLab gave no answer.");
    return data;
  }
  return {
    provider: "gitlab",
    scopes,
    async *list(name, signal) {
      let isGroup = false;
      for await (const projects of pages<GitLabProject>(async (after) => {
        type Reply = { group: { projects: Page<GitLabProject> } | null };
        const { group } = await ask<Reply>(GROUP, { name, after }, signal);
        return group?.projects;
      })) {
        isGroup = true;
        yield projects.flatMap(gitlabRepository);
      }
      if (isGroup) return;
      type Reply = { project: GitLabProject | null };
      const { project } = await ask<Reply>(SINGLE, { name }, signal);
      if (!project?.repository)
        throw new Error("No group or project that the token can read is called this.");
      yield gitlabRepository(project);
    },
    remote: (slug) => ({
      url: `${instance}/${projectPath(slug, instance)}.git`,
      env: gitAuthEnv(new URL(instance).origin, options.token),
    }),
  };
}

const REPOSITORY = `databaseId nameWithOwner description isArchived
  defaultBranchRef { name target { oid } }
  repositoryTopics(first: 20) { nodes { topic { name } } }`;
// A fork repeats what is somewhere else.
const OWNER = `query($name: String!, $after: String) {
  repositoryOwner(login: $name) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, isFork: false) {
      pageInfo { hasNextPage endCursor }
      nodes { ${REPOSITORY} }
    }
  }
}`;
const ONE = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${REPOSITORY} }
}`;

interface GitHubRepository {
  databaseId: number;
  nameWithOwner: string;
  description: string | null;
  isArchived: boolean;
  defaultBranchRef: { name: string; target: { oid: string } | null } | null;
  repositoryTopics: { nodes: { topic: { name: string } }[] };
}

const githubRepository = (repository: GitHubRepository): HostedProject => ({
  provider: "github",
  hostId: String(repository.databaseId),
  slug: repository.nameWithOwner,
  description: repository.description ?? "",
  topics: repository.repositoryTopics.nodes.map(({ topic }) => topic.name),
  branch: repository.defaultBranchRef?.name ?? null,
  head: repository.defaultBranchRef?.target?.oid ?? null,
  archived: repository.isArchived,
});

export function githubRepositories(
  scopes: Scopes,
  query: typeof githubQuery = githubQuery,
): RepositoryHost {
  async function ask<T>(text: string, variables: object, signal: AbortSignal) {
    try {
      const reply = await patiently(
        () => query(text, variables, signal),
        (error) => error instanceof RepositoryError && error.code === "unreachable",
        signal,
      );
      return (reply as { data: T }).data;
    } catch (cause) {
      // The GitHub CLI fails in the same way for a name that nobody has.
      throw new Error("GitHub did not list it. Check the name and gh auth status.", { cause });
    }
  }
  return {
    provider: "github",
    scopes,
    async *list(name, signal) {
      const [owner, repository] = name.split("/");
      if (repository) {
        type Reply = { repository: GitHubRepository | null };
        const reply = await ask<Reply>(ONE, { owner, name: repository }, signal);
        if (!reply.repository) throw new Error("GitHub has no such repository.");
        yield [githubRepository(reply.repository)];
        return;
      }
      let found = false;
      for await (const repositories of pages<GitHubRepository>(async (after) => {
        type Reply = { repositoryOwner: { repositories: Page<GitHubRepository> } | null };
        const reply = await ask<Reply>(OWNER, { name, after }, signal);
        return reply.repositoryOwner?.repositories;
      })) {
        found = true;
        yield repositories.map(githubRepository);
      }
      if (!found) throw new Error("GitHub has no such owner.");
    },
    remote: (slug) => ({
      url: `https://github.com/${githubProject(slug)}.git`,
      env: {
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
        GIT_CONFIG_VALUE_1: "!gh auth git-credential",
      },
    }),
  };
}
