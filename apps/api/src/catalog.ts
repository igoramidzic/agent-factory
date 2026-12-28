/** The repositories a person can choose for a chat, and the commit each of them is at. */

import {
  catalogQuerySchema,
  githubRepoRequestSchema,
  gitlabRepoRequestSchema,
  initialState,
  listRepositoryFiles,
  managedWorkspaces,
  readErrors,
  repositoryBranchesQuerySchema,
  repositoryFilesQuerySchema,
  RepositoryError,
  ROUTES,
  turnFailureMessage,
  type BranchedRepo,
  type CatalogQuery,
  type CatalogResponse,
  type ChatRepository,
  type ChatSource,
  type GitLabStatusResponse,
  type Repo,
  type RepositoryAccess,
  type RepositoryBranches,
  type RepositoryBranchesQuery,
  type RepositoryFiles,
  type RepositoryFilesQuery,
  type RepositoryRevision,
} from "@af/core";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { z } from "zod";
import { repositoryUrl } from "./dto";
import { HttpError } from "./errors";
import { parse, userOf } from "./http";
import { type ConversationRepositories, currentRevision } from "./repositories";
import type { Service } from "./service";

/** Long enough for a slow code host, and short enough for the person who waits for it. */
export const READ_MS = 15_000;

export type Catalog = ReturnType<typeof createCatalog>;

/** A repository of the catalog as this person may read it, before any chat has it. */
const accessTo = (
  repositories: ConversationRepositories,
  requesterId: string,
  repo: Repo,
  signal: AbortSignal,
  baseBranch?: string,
): RepositoryAccess =>
  repositories(
    {
      requesterId,
      tlaId: repo.tlaId,
      repoId: repo.id,
      options: { workflow: "conversation", ...(baseBranch && { baseBranch }) },
      state: { ...initialState(), pinnedSlug: repo.slug, pinnedProvider: repo.scmProvider },
    },
    signal,
  );

export function createCatalog(service: Service, log: FastifyBaseLogger) {
  const { store, chat, privateRepositories, enabled, editable } = service;

  const repositoriesOf = async (userId: string) =>
    (await store.listReposForUser(userId)).filter(enabled);

  function select(catalog: Repo[], ref: ChatRepository): Repo {
    const repo = catalog.find((r) => r.tlaKey === ref.tla && r.name === ref.repo);
    if (!repo)
      throw new HttpError(403, "forbidden", "Choose an accessible repository from your catalog.");
    return repo;
  }

  /** The commit the branch is at now, which also proves that the person can open it. */
  async function pin(userId: string, repo: Repo, baseBranch?: string): Promise<RepositoryRevision> {
    if (!privateRepositories)
      throw new HttpError(409, "conflict", "Repository access is unavailable.");
    const limit = AbortSignal.timeout(READ_MS);
    let silent;
    let disconnected;
    try {
      return await currentRevision(privateRepositories, userId, repo, limit, baseBranch);
    } catch (error) {
      // Provider errors can include private URLs and tokens: log only what kind it was.
      const reason =
        error instanceof RepositoryError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown";
      disconnected = reason === "disconnected";
      silent = limit.aborted || reason === "unreachable";
      log.warn({ repoId: repo.id, reason }, "could not open a repository");
    }
    throw new HttpError(
      409,
      "conflict",
      disconnected
        ? turnFailureMessage("repository_disconnected")
        : silent
          ? readErrors.unreachable
          : "Could not open the selected repository. Check access and retry.",
    );
  }

  /** The other repositories of a chat that works in `primary`. */
  function besides(
    primary: Repo,
    refs: (ChatRepository & { baseBranch?: string | undefined })[],
    catalog: Repo[],
  ): BranchedRepo[] {
    const repos = refs.map(({ baseBranch, ...ref }) => ({
      ...select(catalog, ref),
      ...(baseBranch && { baseBranch }),
    }));
    const seen = new Set([primary.id]);
    for (const repo of repos) {
      if (seen.has(repo.id))
        throw new HttpError(400, "invalid_request", "Choose each repository only once.");
      seen.add(repo.id);
    }
    return repos;
  }

  /** Each with its commit. One the chat `holds` already stays there, unless its branch changes. */
  function pinAll(
    userId: string,
    repos: BranchedRepo[],
    holds: ChatSource[] = [],
  ): Promise<ChatSource[]> {
    return Promise.all(
      repos.map(async ({ baseBranch, ...repo }) => {
        const { id, tlaId, tlaKey: tla, name, slug } = repo;
        const previous = holds.find(
          (r) =>
            r.id === id &&
            r.tlaId === tlaId &&
            r.slug === slug &&
            r.revision.provider === repo.scmProvider &&
            (!baseBranch || r.revision.ref === baseBranch),
        );
        const revision = previous?.revision ?? (await pin(userId, repo, baseBranch));
        return { id, tlaId, tla, repo: name, slug, revision };
      }),
    );
  }

  /** The repositories a project names, each one checked to open for this person. */
  async function forProject(userId: string, refs: ChatRepository[]): Promise<Repo[]> {
    if (!refs.length) return [];
    const catalog = await repositoriesOf(userId);
    const repos = refs.map((ref) => select(catalog, ref));
    await Promise.all(repos.map((repo) => pin(userId, repo)));
    return repos;
  }

  /** The paths to mention in a message, of a chat's repository or of one from the catalog. */
  async function files(
    userId: string,
    query: RepositoryFilesQuery,
    signal: AbortSignal,
  ): Promise<RepositoryFiles> {
    const unavailable = new HttpError(403, "forbidden", "Repository files are unavailable.");
    if (!privateRepositories) throw unavailable;
    if ("taskId" in query) {
      const task = await store.getTaskForUser(query.taskId, userId);
      if (!task || task.options.reviewOnly) throw new HttpError(404, "not_found", "No such task.");
      if ((task.options.scopeVersion ?? 0) !== query.version)
        throw new HttpError(409, "conflict", "The selected repositories have changed.");
      try {
        const workspace = managedWorkspaces({
          repositories: privateRepositories,
          workingDraft: (task) => store.workingDraft(task),
          shell: false,
          publishes: () => false,
        });
        const { tools, repo } = await workspace.open(task, { receipts: [] }, signal);
        if (!repo || !enabled(repo)) throw unavailable;
        const other = tools.contextRepositories?.[query.source - 1];
        const access = query.source === 0 ? tools.repository : other?.repository;
        if (!access) throw unavailable;
        return await listRepositoryFiles(
          access,
          signal,
          query.source === 0 ? tools.drafts.current : other?.draft,
        );
      } catch {
        throw unavailable;
      }
    }
    const repo = select(await repositoriesOf(userId), query);
    try {
      return await listRepositoryFiles(
        accessTo(privateRepositories, userId, repo, signal, query.baseBranch),
        signal,
      );
    } catch {
      throw unavailable;
    }
  }

  /** The branches to start work from, the default one first. */
  async function branches(
    userId: string,
    { search = "", ...ref }: RepositoryBranchesQuery,
    signal: AbortSignal,
  ): Promise<RepositoryBranches> {
    const unavailable = new HttpError(409, "conflict", "The branches could not be listed.");
    const repo = select(await repositoriesOf(userId), ref);
    try {
      const access = privateRepositories && accessTo(privateRepositories, userId, repo, signal);
      const found = await access?.branches?.(search);
      if (!found) throw unavailable;
      await access?.authorize();
      const others = found.branches.filter((name) => name !== found.default);
      const matches = found.default.toLowerCase().includes(search.toLowerCase());
      return { ...found, branches: matches ? [found.default, ...others] : others };
    } catch {
      throw unavailable;
    }
  }

  /** What a client needs to offer: the repositories, and everything chats can do here. */
  async function read(userId: string, query: CatalogQuery = {}): Promise<CatalogResponse> {
    const { gitlab, personalGitLab, transcription, imageModels } = service;
    const tlas = (await store.listCatalogForUser(userId))
      .map((tla) => ({ ...tla, repos: tla.repos.filter(enabled) }))
      .filter((tla) => tla.repos.length);
    let additional: Omit<CatalogResponse, "tlas"> = {};
    if (query.discover === "gitlab" && gitlab) {
      additional = personalGitLab
        ? await personalGitLab.discover(userId, tlas, query)
        : {
            warning:
              "Only saved repositories are shown. A shared GitLab account cannot establish your personal project access.",
          };
    }
    const search = query.search?.toLowerCase();
    return {
      conversationsAvailable: true,
      chatModes: true,
      chatWorkspace: true,
      ...(service.findsRepositories && { autoSelectAvailable: true as const }),
      projects: true,
      ...(service.requestHosts && service.suggestions && { projectSuggestions: true as const }),
      ...(privateRepositories && { workspaceEnvironments: true, branches: true as const }),
      chatGitLabDiscovery: !!personalGitLab,
      imageModels,
      ...(chat && {
        ...(chat.shell && { executionAvailable: true }),
        ...(chat.unisolated && { unisolatedCommands: true as const }),
        editingAvailable: true,
        ...(chat.publishes.length && service.submitPublication && { publicationAvailable: true }),
      }),
      ...(personalGitLab?.perUser && { readOnlyChats: true as const }),
      ...(service.github && { githubAvailable: true }),
      ...additional,
      ...(service.taskModels && { taskModels: service.taskModels }),
      ...(service.subagents && { subagents: service.subagents }),
      ...(transcription && {
        transcription: { sampleRate: transcription.transcriber.sampleRate },
      }),
      tlas: (query.cursor ? [] : tlas)
        .map((tla) => ({
          key: tla.key,
          name: tla.name,
          description: tla.description,
          repos: tla.repos
            .filter(
              (repo) =>
                !search ||
                [tla.key, repo.name, repo.slug, repo.description, ...repo.aliases].some((s) =>
                  s.toLowerCase().includes(search),
                ),
            )
            .map((repo) => ({
              name: repo.name,
              slug: repo.slug,
              description: repo.description,
              aliases: repo.aliases,
              ...(chat && !editable(repo) && { readOnly: true }),
              scmProvider: repo.scmProvider,
              ...(repo.defaultBranch && { defaultBranch: repo.defaultBranch }),
              repoUrl: repositoryUrl(repo, service.gitlabUrl),
            })),
        }))
        .filter((tla) => !search || tla.repos.length),
    };
  }

  return { repositoriesOf, select, besides, pin, pinAll, forProject, files, branches, read };
}

/** Also the repositories a person adds from the accounts they connected. */
export function registerCatalog(
  api: FastifyInstance,
  { github, gitlab }: Pick<Service, "github" | "gitlab">,
  catalog: Catalog,
) {
  api.get(ROUTES.catalog, (request) =>
    catalog.read(userOf(request), parse(catalogQuerySchema, request.query)),
  );
  api.get(ROUTES.repositoryFiles, (request) =>
    catalog.files(
      userOf(request),
      parse(repositoryFilesQuerySchema, request.query),
      AbortSignal.timeout(READ_MS),
    ),
  );
  api.get(ROUTES.repositoryBranches, (request) =>
    catalog.branches(
      userOf(request),
      parse(repositoryBranchesQuerySchema, request.query),
      AbortSignal.timeout(READ_MS),
    ),
  );

  if (github) {
    api.get(ROUTES.github, () => github.status());
    api.put(ROUTES.githubRepos, async (request) => {
      const { slug } = parse(githubRepoRequestSchema, request.body);
      return github.add(userOf(request), slug);
    });
  }
  if (gitlab) {
    api.get(ROUTES.gitlab, async (request): Promise<GitLabStatusResponse> => {
      const query = parse(z.object({ search: z.string().max(200).optional() }), request.query);
      return gitlab.status(userOf(request), query.search);
    });
    api.put(ROUTES.gitlabRepos, async (request) => {
      const body = parse(gitlabRepoRequestSchema, request.body);
      await gitlab.setRepo(userOf(request), body.slug, body.added);
      return { ok: true as const };
    });
  }
}
