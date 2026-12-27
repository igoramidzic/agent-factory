import type { ListedRepository } from "@af/codebase-index";
import { describe, expect, it } from "vitest";
import { githubRepositories, gitlabRepositories, type RepositoryHost } from "../src/hosts";

const signal = AbortSignal.timeout(5000);
const scopes = { names: ["acme"], except: [] };
async function listOf(host: RepositoryHost, name = "acme") {
  const pages: ListedRepository[][] = [];
  for await (const page of host.list(name, signal)) pages.push(page);
  return pages;
}
type Variables = Record<string, string | null>;

/** GitLab as far as the job asks it. `answer` gets the name of what is asked for and its variables. */
function gitlab(
  answer: (what: "group" | "project", variables: Variables) => object,
  { url = "https://gitlab.example.com", status = 200 } = {},
) {
  const asked: Request[] = [];
  const host = gitlabRepositories(
    {
      ...{ url, token: "glpat-secret" },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        asked.push(request.clone());
        const { query, variables } = (await request.json()) as {
          query: string;
          variables: Variables;
        };
        const what = query.includes("group(") ? "group" : "project";
        return new Response(JSON.stringify(answer(what, variables)), { status });
      },
    },
    scopes,
  );
  return { host, asked };
}
const project = (id: number, fullPath: string, more: object = {}) => ({
  id: "gid://gitlab/Project/" + id,
  ...{ fullPath, description: null, topics: null, archived: false },
  repository: { rootRef: "main", empty: false, tree: { lastCommit: { sha: "a".repeat(40) } } },
  ...more,
});
const group = (nodes: (object | null)[], endCursor: string | null = null) => ({
  data: { group: { projects: { pageInfo: { hasNextPage: !!endCursor, endCursor }, nodes } } },
});

describe("the repositories of GitLab", () => {
  it("are all of a group, page by page, as long as somebody works on them", async () => {
    const { host, asked } = gitlab((_, { after }) =>
      after
        ? group([
            project(3, "acme/old", { archived: true }),
            // The account may see the project and not its code.
            project(4, "acme/closed", { repository: null }),
            null,
            project(5, "acme/empty", { repository: { rootRef: null, empty: true, tree: null } }),
          ])
        : group(
            [
              project(1, "acme/a", { description: "First", topics: ["pay"] }),
              project(2, "acme/b/c"),
            ],
            "next",
          ),
    );
    const known = { provider: "gitlab", description: "", topics: [], branch: "main" };
    expect(await listOf(host)).toEqual([
      [
        {
          ...{ ...known, hostId: "1", slug: "acme/a", head: "a".repeat(40) },
          ...{ description: "First", topics: ["pay"] },
        },
        { ...known, hostId: "2", slug: "acme/b/c", head: "a".repeat(40) },
      ],
      [{ ...known, hostId: "5", slug: "acme/empty", branch: null, head: null }],
    ]);
    expect(asked.map(({ url }) => url)).toEqual(
      Array(2).fill("https://gitlab.example.com/api/graphql"),
    );
  });

  it("can be a single project", async () => {
    const { host } = gitlab((what, { name }) =>
      what === "group" ? { data: { group: null } } : { data: { project: project(7, name!) } },
    );
    expect(await listOf(host, "acme/shop")).toMatchObject([[{ hostId: "7", slug: "acme/shop" }]]);
  });

  it("are never fewer because GitLab gave half an answer", async () => {
    const nobody = gitlab((what) => ({ data: { [what]: null } }));
    await expect(listOf(nobody.host)).rejects.toThrow(
      "No group or project that the token can read",
    );
    const half = gitlab(() => ({
      ...group([project(1, "acme/a")]),
      errors: [{ message: "Timeout" }],
    }));
    await expect(listOf(half.host)).rejects.toThrow("Timeout");
    const nothing = gitlab(() => ({}));
    await expect(listOf(nothing.host)).rejects.toThrow("GitLab gave no answer.");
  });

  it.for([401, 403])("say which token to look at when GitLab answers %i", async (status) => {
    const { host } = gitlab(() => ({ message: "insufficient_scope" }), { status });
    await expect(listOf(host)).rejects.toThrow("AF_CODEBASE_INDEX_GITLAB_TOKEN");
    const { host: broken } = gitlab(() => ({ message: "Down" }), { status: 500 });
    await expect(listOf(broken)).rejects.toThrow("Down");
  });

  it("are fetched with the token in the environment, and never in the address", () => {
    const { host } = gitlab(() => ({}), { url: "https://example.com/gitlab/" });
    const { url, env } = host.remote("acme/shop");
    expect(url).toBe("https://example.com/gitlab/acme/shop.git");
    expect(url + Object.keys(env).join()).not.toContain("glpat-secret");
    expect(Object.values(env).join()).toMatch(/Authorization: Basic /i);
  });
});

describe("the repositories of GitHub", () => {
  const repository = (databaseId: number, nameWithOwner: string, more: object = {}) => ({
    ...{ databaseId, nameWithOwner, description: null, isArchived: false },
    defaultBranchRef: { name: "main", target: { oid: "b".repeat(40) } },
    repositoryTopics: { nodes: [{ topic: { name: "pay" } }] },
    ...more,
  });
  const github = (answer: (variables: Variables) => object) =>
    githubRepositories(scopes, (_, variables) =>
      Promise.resolve({ data: answer(variables as Variables) }),
    );

  it("are all of an owner, page by page, or a single one", async () => {
    const all = github(({ after }) => ({
      repositoryOwner: {
        repositories: after
          ? {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [repository(3, "acme/new", { defaultBranchRef: null })],
            }
          : {
              pageInfo: { hasNextPage: true, endCursor: "next" },
              nodes: [repository(1, "acme/a"), repository(2, "acme/old", { isArchived: true })],
            },
      },
    }));
    const known = { provider: "github", description: "", topics: ["pay"] };
    expect(await listOf(all)).toEqual([
      [{ ...known, hostId: "1", slug: "acme/a", branch: "main", head: "b".repeat(40) }],
      [{ ...known, hostId: "3", slug: "acme/new", branch: null, head: null }],
    ]);
    const one = github(({ owner, name }) => ({ repository: repository(9, `${owner}/${name}`) }));
    expect(await listOf(one, "acme/shop")).toMatchObject([[{ hostId: "9", slug: "acme/shop" }]]);
    expect(one.remote("acme/shop").url).toBe("https://github.com/acme/shop.git");
  });

  it("say so when there are none of that name", async () => {
    const nobody = github(() => ({ repositoryOwner: null, repository: null }));
    await expect(listOf(nobody)).rejects.toThrow("no such owner");
    await expect(listOf(nobody, "acme/shop")).rejects.toThrow("no such repository");
    const failing = githubRepositories(scopes, () => Promise.reject(new Error("exit code 1")));
    await expect(listOf(failing)).rejects.toThrow("gh auth status");
  });
});
