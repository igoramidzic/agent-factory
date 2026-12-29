import type { AccountStore, CatalogTla, Repo, WorkspaceRepo } from "@af/core";
import { ScmError, type GitLabDirectory, type GitLabProject } from "@af/scm-gitlab";
import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/errors";
import { createGitLabConnect, nameProjects } from "../src/gitlab";

const project = (path: string, extra: Partial<GitLabProject> = {}): GitLabProject => ({
  path,
  description: "",
  defaultBranch: "main",
  url: `https://gitlab.example.test/${path}`,
  role: "developer",
  canPush: true,
  archived: false,
  ...extra,
});

function repo(tlaKey: string, name: string, slug: string, scmProvider: string): Repo {
  return {
    id: `${tlaKey}/${name}`,
    tlaId: tlaKey,
    tlaKey,
    name,
    slug,
    scmProvider,
    description: "",
    aliases: [],
    defaultBranch: "main",
    readOnly: false,
  };
}

/** A store holding a catalog file's TLAs and, once something is added, a workspace. */
function fakeStore(file: CatalogTla[] = []) {
  let workspace: CatalogTla | null = null;
  return {
    synced: [] as WorkspaceRepo[][],
    listCatalogForUser: () => Promise.resolve([...file, ...(workspace ? [workspace] : [])]),
    syncWorkspace(input: Parameters<AccountStore["syncWorkspace"]>[0]) {
      const repos =
        typeof input.repos === "function" ? input.repos(this.synced.at(-1) ?? []) : input.repos;
      this.synced.push(repos);
      workspace = {
        id: "ws",
        key: input.key,
        name: input.name,
        description: "",
        settings: { scmProvider: input.provider, submission: "members" },
        repos: repos.map((entry) => ({
          ...repo(input.key, entry.name, entry.slug, input.provider),
          readOnly: !!entry.readOnly,
        })),
      };
      return Promise.resolve();
    },
    readOnlyInWorkspace: (_user: string, _provider: string, ids: string[]) =>
      Promise.resolve(
        (workspace?.repos ?? []).filter((entry) => entry.readOnly && ids.includes(entry.id)),
      ),
    allowEditsInWorkspace(_user: string, _provider: string, ids: string[]) {
      for (const entry of workspace?.repos ?? [])
        if (ids.includes(entry.id)) entry.readOnly = false;
      return Promise.resolve();
    },
  };
}

function fakeDirectory(
  projects: GitLabProject[],
  extra: Partial<GitLabDirectory> = {},
): GitLabDirectory {
  return {
    url: "https://gitlab.example.test",
    whoami: () => Promise.resolve({ id: "7", login: "igor", name: "Igor", email: null }),
    tokenInfo: () => Promise.resolve({ name: "factory", scopes: ["api"], expiresAt: null }),
    listProjects: () => Promise.resolve(projects),
    getProject: (path) => Promise.resolve(projects.find((entry) => entry.path === path) ?? null),
    ...extra,
  };
}

const fileTla: CatalogTla = {
  id: "KEY",
  key: "KEY",
  name: "My team",
  description: "",
  settings: { scmProvider: "git", submission: "members" },
  repos: [
    repo("KEY", "payments-api", "my-group/payments-api", "git"),
    repo("KEY", "docs", "https://gitlab.example.com/my-group/docs.git", "git"),
    repo("KEY", "real", "git@gitlab.corp.test:team/real.git", "git"),
  ],
};

const connect = (
  directory: GitLabDirectory | null,
  store: ReturnType<typeof fakeStore> = fakeStore(),
) =>
  createGitLabConnect({
    url: "https://gitlab.example.test/",
    directory,
    store,
    catalogPath: "config/factory.yaml",
  });

describe("nameProjects", () => {
  it("keeps different GitLab paths distinct when replacing slashes would give them the same name", () => {
    const named = nameProjects(
      ["a/b/api", "a-b/api", "x/a-b-api"].map((slug) => ({
        slug,
        description: "",
        defaultBranch: "main",
      })),
    );
    expect(new Set(named.map((r) => r.name)).size).toBe(3);
  });

  it("uses short names, and whole paths where two projects share one", () => {
    const named = nameProjects([
      { slug: "a/b/api", description: "", defaultBranch: "main" },
      { slug: "c/api", description: "", defaultBranch: "main" },
      { slug: "c/web", description: "", defaultBranch: "main" },
    ]);
    expect(named.map((entry) => entry.name)).toEqual(["a-b-api", "c-api", "web"]);
  });
});

describe("the GitLab connection", () => {
  it("retains a read-only catalog override when the GitLab project is selected by path", async () => {
    const existing = {
      ...repo("DEV", "code", "git@gitlab.example.test:team/code.git", "git"),
      readOnly: true,
    };
    const tlas = [{ ...fileTla, key: "DEV", repos: [existing] }];
    const store = fakeStore(tlas);
    const service = connect(fakeDirectory([project("team/code")]), store);
    expect(await service.discover("me", tlas, {})).toMatchObject({ gitlab: [], nextCursor: null });
    expect(await service.select("me", "team/code")).toEqual(existing);
    expect(store.synced).toHaveLength(0);
  });

  it("lists readable projects for personal chats and still requires writes for tasks", async () => {
    const store = fakeStore();
    const projects = [
      project("other/library", { canPush: false, role: "reporter" }),
      project("other/legacy", { canPush: false, archived: true }),
      project("other/empty", { defaultBranch: null }),
    ];
    const directory = fakeDirectory(projects, {
      listProjects: async (options) => (options?.scope === "all" ? projects : []),
    });
    const options = { url: directory.url, store, catalogPath: null };
    const personal = createGitLabConnect({
      ...options,
      directory: async (user) => (user === "me" ? directory : null),
    });
    expect((await personal.status("me")).projects).toHaveLength(3);
    expect((await personal.discover("me", [], { scope: "all" })).gitlab).toEqual([
      { slug: "other/library", blocked: "No push access" },
      { slug: "other/legacy", blocked: "Archived" },
      { slug: "other/empty", blocked: "No default branch" },
    ]);
    await expect(personal.select("me", "other/library")).rejects.toThrow("No push access");
    await expect(personal.select("me", "other/empty", "chat")).rejects.toThrow("no branch");
    await expect(personal.select("someone", "other/library", "chat")).rejects.toThrow("Connect");
    const shared = createGitLabConnect({ ...options, directory });
    await expect(shared.select("me", "other/library", "chat")).rejects.toThrow("No push access");
    await personal.setRepo("me", "other/library", true);
    await personal.setRepo("me", "other/legacy", true);
    expect(store.synced.at(-1)?.map((r) => r.readOnly)).toEqual([true, true]);
  });

  it("notices push access that came after a project was saved", async () => {
    const saved = project("team/ui", { canPush: false, role: "reporter" });
    const kept = project("team/docs", { canPush: false, role: "reporter" });
    const store = fakeStore();
    const getProject = vi.fn<GitLabDirectory["getProject"]>(
      async (path) => [saved, kept].find((entry) => entry.path === path) ?? null,
    );
    const service = createGitLabConnect({
      url: "https://gitlab.example.test/",
      directory: async () => fakeDirectory([], { getProject }),
      store,
      catalogPath: null,
    });
    const { id, readOnly } = await service.select("me", saved.path, "chat");
    const other = await service.select("me", kept.path, "chat");
    expect([readOnly, other.readOnly]).toEqual([true, true]);
    expect(await service.recheck("me", [id, other.id])).toEqual([]);
    saved.canPush = true;
    // An outage changes nothing.
    getProject.mockRejectedValueOnce(new ScmError("GitLab is down", 502));
    expect(await service.recheck("me", [id])).toEqual([]);
    expect(await service.recheck("me", [id, other.id])).toEqual([id]);
    expect((await service.select("me", saved.path)).readOnly).toBe(false);
    // What can be changed already is not asked about again.
    getProject.mockClear();
    expect(await service.recheck("me", [id])).toEqual([]);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("reports a broken directory cursor instead of looping and refuses ambiguous configured projects", async () => {
    const store = fakeStore([
      {
        ...fileTla,
        repos: [
          repo("KEY", "one", "team/code", "gitlab"),
          repo("KEY", "two", "https://gitlab.example.test/team/code.git", "gitlab"),
        ],
      },
    ]);
    const service = connect(fakeDirectory([project("team/code"), project("team/tools")]), store);
    expect((await service.discover("me", [], { limit: 1 })).warning).toContain("cursor");
    await expect(service.select("me", "team/code")).rejects.toMatchObject({ status: 409 });
    expect(store.synced).toHaveLength(0);
  });

  it("says the token is missing, and still shows where the listed repositories come from", async () => {
    const status = await connect(null, fakeStore([fileTla])).status("me");
    expect(status.hasToken).toBe(false);
    expect(status.problem).toContain("GITLAB_TOKEN is not set");
    expect(status.repos.map((entry) => [entry.ref, entry.source])).toEqual([
      ["KEY/payments-api", "file"],
      ["KEY/docs", "file"],
      ["KEY/real", "file"],
    ]);
    // The example catalog's entries are called what they are; a real one is not.
    expect(status.warnings).toHaveLength(1);
    expect(status.warnings[0]).toContain("KEY/payments-api, KEY/docs are placeholders");
    expect(status.warnings[0]).toContain("config/factory.yaml");
  });

  it("tells someone whose own token is gone how to get it back, not about GITLAB_TOKEN", async () => {
    const service = createGitLabConnect({
      url: "https://gitlab.example.test/",
      directory: () => Promise.resolve(null),
      missingToken: "Sign in again.",
      store: fakeStore(),
      catalogPath: null,
    });
    expect((await service.status("me")).problem).toBe("Sign in again.");
    await expect(service.setRepo("me", "team/api", true)).rejects.toThrow("Sign in again.");
  });

  it("reports whose token it is and what it can reach", async () => {
    const store = fakeStore();
    const service = connect(
      fakeDirectory([
        project("team/api"),
        project("team/readonly", { role: "reporter", canPush: false }),
      ]),
      store,
    );
    await service.setRepo("me", "team/api", true);
    const status = await service.status("me");
    expect(status.problem).toBeNull();
    expect(status.warnings).toEqual([]);
    expect(status.account).toEqual({ login: "igor", name: "Igor" });
    expect(status.projects.map((entry) => [entry.slug, entry.state, entry.canPush])).toEqual([
      ["team/api", "added", true],
      ["team/readonly", "available", false],
    ]);
    expect(status.repos).toEqual([
      { ref: "gitlab/api", slug: "team/api", provider: "gitlab", source: "added" },
    ]);
  });

  it("explains a refused token and a certificate it does not trust", async () => {
    const refused = await connect(
      fakeDirectory([], {
        whoami: () => Promise.reject(new ScmError("GitLab: 401 Unauthorized.", 401)),
      }),
    ).status("me");
    expect(refused.account).toBeNull();
    expect(refused.problem).toContain("401 Unauthorized");

    const untrusted = await connect(
      fakeDirectory([], {
        whoami: () =>
          Promise.reject(new ScmError("could not reach it (SELF_SIGNED_CERT_IN_CHAIN: x).")),
      }),
    ).status("me");
    expect(untrusted.problem).toContain("NODE_EXTRA_CA_CERTS");
  });

  it("carries on with a fine-grained token that may not read its own user", async () => {
    const status = await connect(
      fakeDirectory([project("team/api")], {
        whoami: () => Promise.reject(new ScmError("GitLab: Access denied: needs User: Read.", 403)),
        tokenInfo: () => Promise.resolve(null),
      }),
    ).status("me");
    expect(status.problem).toBeNull();
    expect(status.account).toBeNull();
    expect(status.warnings[0]).toContain("would not say whose it is");
    expect(status.projects.map((entry) => entry.slug)).toEqual(["team/api"]);
  });

  it("warns about a token that cannot open merge requests", async () => {
    const status = await connect(
      fakeDirectory([], {
        tokenInfo: () =>
          Promise.resolve({ name: "t", scopes: ["read_api"], expiresAt: "2020-01-01" }),
      }),
    ).status("me");
    expect(status.problem).toBeNull();
    expect(status.warnings.join(" ")).toContain("needs api");
    expect(status.warnings.join(" ")).toContain("expires on 2020-01-01");
  });

  it("adds and removes projects, keeping the others", async () => {
    const store = fakeStore();
    const service = connect(fakeDirectory([project("team/api"), project("team/web")]), store);
    await service.setRepo("me", "team/api", true);
    await service.setRepo("me", "team/web", true);
    await service.setRepo("me", "team/api", true);
    expect(store.synced.at(-1)?.map((entry) => entry.slug)).toEqual(["team/web", "team/api"]);
    await service.setRepo("me", "TEAM/API", false);
    expect(store.synced.at(-1)).toEqual([
      { name: "web", slug: "team/web", description: "", defaultBranch: "main" },
    ]);
  });

  it("refuses a project that is not there or has no branch", async () => {
    const service = connect(fakeDirectory([project("team/empty", { defaultBranch: null })]));
    const missing = (await service
      .setRepo("me", "team/nope", true)
      .catch((e: unknown) => e)) as HttpError;
    expect(missing).toBeInstanceOf(HttpError);
    expect(missing.status).toBe(404);
    await expect(service.setRepo("me", "team/empty", true)).rejects.toThrow(/no branch yet/);
  });
});
