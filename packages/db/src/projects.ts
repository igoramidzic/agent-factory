import { createHash } from "node:crypto";
import {
  type ChatSource,
  type NewTask,
  type Project,
  type ProjectValues,
  type Repo,
  StoreError,
  type WorkspaceEnvironment,
} from "@af/core";
import type { Db } from "./db";

// Projects were saved environments first, and the table still has their name.
const columns = `id, name, version, profile, repositories, instructions`;

function clean<T extends Project>(row: T): T {
  if (row.instructions === null) delete row.instructions;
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

export async function listProjects(db: Db, user: string) {
  const { rows } = await db.query<Project>(
    `SELECT ${columns} FROM workspace_environments WHERE requester_id=$1 ORDER BY lower(name),id`,
    [user],
  );
  return rows.map(clean);
}

export async function findProject(db: Db, user: string, id: string) {
  const { rows } = await db.query<Project>(
    `SELECT ${columns} FROM workspace_environments WHERE requester_id=$1 AND id=$2`,
    [user, id],
  );
  return rows[0] ? clean(rows[0]) : null;
}

/** Without a version, whatever the project is now. */
export async function lockProject(
  db: Db,
  user: string,
  { id, version }: { id: string; version?: number | undefined },
  edit: boolean,
) {
  const { rows } = await db.query<Project & { binding: string }>(
    `SELECT ${columns}, binding FROM workspace_environments WHERE requester_id=$1 AND id=$2 FOR ${edit ? "UPDATE" : "KEY SHARE"}`,
    [user, id],
  );
  if (!rows[0]) throw new StoreError("not_found", "No such project.");
  if (version !== undefined && rows[0].version !== version)
    throw new StoreError(
      "conflict",
      "This was changed in the meantime. Refresh and review the latest version.",
    );
  return clean(rows[0]);
}

/**
 * Where a new chat belongs, and what it is launched with, given the repositories its request
 * names. A chat can name others than its project's: it still belongs there and gets the
 * project's instructions, but not the toolchain that was picked for the project's own.
 */
export async function launchProject(
  db: Db,
  user: string,
  input: Pick<NewTask, "projectId" | "environment">,
  repos: (Repo | ChatSource)[],
): Promise<{ projectId?: string; snapshot?: WorkspaceEnvironment }> {
  const { projectId, environment = projectId ? { id: projectId } : undefined } = input;
  if (!environment) return {};
  const project = await lockProject(db, user, environment, false);
  const { id, name, version, profile, repositories } = project;
  const same = binding(repos) === project.binding;
  const names = (refs: { tla: string; repo: string }[]) =>
    JSON.stringify(refs.map(({ tla, repo }) => JSON.stringify([tla, repo])).sort());
  const named = repos.map((r) => ("revision" in r ? r : { tla: r.tlaKey, repo: r.name }));
  // The same names for other repositories: the catalog changed under the project.
  if (!same && (input.environment || names(named) === names(repositories)))
    throw new StoreError(
      "conflict",
      "The repositories are no longer the ones that were saved. Review the selection and save it again.",
    );
  if (!same && repositories.length) return { projectId: id };
  return { projectId: id, snapshot: { id, name, version, profile, repositories } };
}

/** `repos` are the ones the project names, in its order. */
export async function saveProject(db: Db, user: string, project: ProjectValues, repos: Repo[]) {
  const { id, name, version, profile } = project;
  if (id) await lockProject(db, user, { id, version }, true);
  const values = [
    user,
    name,
    profile,
    JSON.stringify(repos.map(({ tlaKey: tla, name: repo }) => ({ tla, repo }))),
    binding(repos),
    project.instructions ?? null,
  ];
  const { rows } = await uniqueName(
    id
      ? db.query<Project>(
          `UPDATE workspace_environments
           SET name=$2, profile=$3, repositories=$4, binding=$5, instructions=$6,
             version=version+1
           WHERE requester_id=$1 AND id=$7 RETURNING ${columns}`,
          [...values, id],
        )
      : db.query<Project>(
          `INSERT INTO workspace_environments
             (requester_id,name,profile,repositories,binding,instructions)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
          values,
        ),
  );
  return clean(rows[0]!);
}

/** Changes the name and nothing else, whatever version the project is at. */
export async function renameProject(db: Db, user: string, id: string, name: string) {
  const { rows } = await uniqueName(
    db.query<Project>(
      `UPDATE workspace_environments SET name=$3, version=version+1
       WHERE requester_id=$1 AND id=$2 RETURNING ${columns}`,
      [user, id, name],
    ),
  );
  if (!rows[0]) throw new StoreError("not_found", "No such project.");
  return clean(rows[0]);
}

export async function deleteProject(
  db: Db,
  user: string,
  project: { id: string; version?: number },
) {
  await lockProject(db, user, project, true);
  await db.query("DELETE FROM workspace_environments WHERE requester_id=$1 AND id=$2", [
    user,
    project.id,
  ]);
}

async function uniqueName<T>(saving: Promise<T>): Promise<T> {
  try {
    return await saving;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "constraint" in error &&
      error.constraint === "workspace_environment_name"
    )
      throw new StoreError("conflict", "You already use that name. Choose another.");
    throw error;
  }
}
