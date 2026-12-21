import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import {
  StoreError,
  defaultDependencyAccess,
  repositoryRevisionSchema,
  type NewTask,
  type ChatSource,
  type Repo,
  type SaveEnvironmentRequest,
  type WorkspaceEnvironment,
} from "@af/core";

type Db = Pick<pg.Pool, "query">;

const columns = `id, name, version, profile, repositories, instructions, dependency_access AS "dependencyAccess"`;

function clean<T extends WorkspaceEnvironment>(row: T): T {
  if (row.instructions === null) delete row.instructions;
  if (row.dependencyAccess === null) delete row.dependencyAccess;
  return row;
}

// The working repository can change at launch. Bind the complete unordered set
// to catalog identities so reusing a name never silently redirects a chat.
function binding(repos: (Repo | ChatSource)[]) {
  const keys = repos.map((r) =>
    JSON.stringify([
      r.id,
      r.tlaId,
      r.slug,
      ...("revision" in r
        ? [r.tla, r.repo, r.revision.provider]
        : [r.tlaKey, r.name, r.scmProvider]),
    ]),
  );
  return createHash("sha256").update(JSON.stringify(keys.sort())).digest("hex");
}

export async function listEnvironments(db: Db, user: string) {
  const { rows } = await db.query<WorkspaceEnvironment>(
    `SELECT ${columns} FROM workspace_environments WHERE requester_id=$1 ORDER BY lower(name),id`,
    [user],
  );
  return rows.map(clean);
}

export async function lockEnvironment(
  db: Db,
  user: string,
  id: string,
  version: number,
  edit: boolean,
) {
  const { rows } = await db.query<WorkspaceEnvironment & { binding: string }>(
    `SELECT ${columns}, binding FROM workspace_environments WHERE requester_id=$1 AND id=$2 FOR ${edit ? "UPDATE" : "SHARE"}`,
    [user, id],
  );
  if (!rows[0]) throw new StoreError("not_found", "No such environment.");
  if (rows[0].version !== version)
    throw new StoreError(
      "conflict",
      "This environment changed. Refresh and review the latest version.",
    );
  return clean(rows[0]);
}

export async function snapshotEnvironment(
  db: Db,
  user: string,
  selection: Pick<WorkspaceEnvironment, "id" | "version">,
  repos: (Repo | ChatSource)[],
): Promise<WorkspaceEnvironment> {
  const { binding: expected, ...snapshot } = await lockEnvironment(
    db,
    user,
    selection.id,
    selection.version,
    false,
  );
  if (binding(repos) !== expected)
    throw new StoreError(
      "conflict",
      "The repositories no longer match this environment. Review the selection and save it again.",
    );
  return snapshot;
}

export async function saveEnvironment(
  db: Db,
  user: string,
  request: SaveEnvironmentRequest,
  repos: Repo[],
) {
  const { id, name, version, profile } = request;
  const refs = repos.map(({ tlaKey: tla, name: repo }) => ({ tla, repo }));
  if (id) await lockEnvironment(db, user, id, version!, true);
  const values = [
    user,
    name,
    profile,
    JSON.stringify(refs),
    binding(repos),
    request.instructions ?? null,
    request.dependencyAccess ?? (id ? null : defaultDependencyAccess),
  ];
  try {
    const { rows } = id
      ? await db.query<WorkspaceEnvironment>(
          `UPDATE workspace_environments
        SET name=$2, profile=$3, repositories=$4, binding=$5, instructions=$6,
            dependency_access=COALESCE($7, dependency_access), version=version+1
        WHERE requester_id=$1 AND id=$8 RETURNING ${columns}`,
          [...values, id],
        )
      : await db.query<WorkspaceEnvironment>(
          `INSERT INTO workspace_environments (requester_id,name,profile,repositories,binding,instructions,dependency_access)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${columns}`,
          values,
        );
    return clean(rows[0]!);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "constraint" in error &&
      error.constraint === "workspace_environment_name"
    )
      throw new StoreError("conflict", "You already have an environment with that name.");
    throw error;
  }
}

// Rotate one pinned set for all targets. Every task receives its own private
// execution scope and the original revisions of every other repository.
export function environmentLaunches(input: NewTask, accessible: Repo[]) {
  const { repo, state, options, editRepoIds } = input;
  if (
    !input.environment ||
    !repo ||
    !state ||
    !editRepoIds?.length ||
    (!options.prepareEnvironment && state.intent !== "edit") ||
    options.baseBranch ||
    state.attachment ||
    !state.pinnedConversation ||
    state.pinnedSlug !== repo.slug ||
    state.pinnedProvider !== repo.scmProvider
  )
    throw new StoreError(
      "invalid",
      "Select a saved environment and an edit or preparation request.",
    );
  const revision = repositoryRevisionSchema.parse({
    provider: repo.scmProvider,
    ref: state.baseBranch,
    sha: state.baseSha,
  });
  const sources: ChatSource[] = [
    {
      id: repo.id,
      tlaId: repo.tlaId,
      tla: repo.tlaKey,
      repo: repo.name,
      slug: repo.slug,
      revision,
    },
    ...(options.contextRepos ?? []),
  ];
  const ids = [repo.id, ...editRepoIds];
  if (new Set(ids).size !== ids.length || ids.length > 5)
    throw new StoreError("invalid", "Choose up to five distinct working repositories.");
  const targets = ids.map((id) => {
    const repository = accessible.find((item) => item.id === id);
    const source = sources.find((item) => item.id === id);
    if (!source || !repository || repository.readOnly)
      throw new StoreError("conflict", "Working repository access changed. Review your selection.");
    return { repository, source, taskId: randomUUID() };
  });
  const environmentThreads = targets.map(({ source, taskId }) => ({
    taskId,
    tla: source.tla,
    repo: source.repo,
  }));
  return targets.map(({ repository, source, taskId }) => ({
    taskId,
    task: {
      ...input,
      repo: repository,
      title: (source.tla + "/" + source.repo + " · " + input.title).slice(0, 120),
      options: {
        ...options,
        environmentThreads,
        contextRepos: sources.filter((item) => item.id !== source.id),
      },
      state: {
        ...state,
        baseBranch: source.revision.ref,
        baseSha: source.revision.sha,
        pinnedSlug: source.slug,
        pinnedProvider: source.revision.provider,
      },
    },
  }));
}
