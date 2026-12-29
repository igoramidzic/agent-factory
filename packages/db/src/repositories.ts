import { type CatalogTla, type ChatSource, type Repo, StoreError, type Tla } from "@af/core";
import type { Db } from "./db";
import { mapRepo, mapTla, type RepoRow, type TaskRow, type TlaRow } from "./rows";

/**
 * Whether `$1` (a user id) may submit against the TLA aliased `t`. A workspace
 * (a TLA with an owner) is its owner's alone: not even admins see into it.
 */
const USER_MAY_USE_TLA = `EXISTS (SELECT 1 FROM users u WHERE u.id = $1) AND (
  t.owner_user_id = $1
  OR (t.owner_user_id IS NULL AND (
    EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND u.is_admin)
    OR t.settings->>'submission' = 'any-user'
    OR EXISTS (SELECT 1 FROM tla_members m WHERE m.tla_id = t.id AND m.user_id = $1)
  ))
)`;

const COLUMNS = `r.id, r.tla_id, t.key AS tla_key, r.name, r.slug, r.scm_provider, r.description,
  r.aliases, r.default_branch, r.setup, r.sandbox_image, r.read_only`;

export async function findRepo(db: Db, repoId: string): Promise<Repo | null> {
  const { rows } = await db.query<RepoRow>(
    `SELECT ${COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id WHERE r.id = $1`,
    [repoId],
  );
  return rows[0] ? mapRepo(rows[0]) : null;
}

export async function findTla(db: Db, tlaId: string): Promise<Tla | null> {
  const { rows } = await db.query<TlaRow>("SELECT * FROM tlas WHERE id = $1", [tlaId]);
  return rows[0] ? mapTla(rows[0]) : null;
}

/** Null when the repository is gone, or no longer this person's to use. */
export async function accessibleRepo(db: Db, userId: string, repoId: string): Promise<Repo | null> {
  const { rows } = await db.query<RepoRow>(
    `SELECT ${COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id
     WHERE r.id=$2 AND r.active AND t.active AND ${USER_MAY_USE_TLA}`,
    [userId, repoId],
  );
  return rows[0] ? mapRepo(rows[0]) : null;
}

/** The repository a chat works in, while its requester may still use it. */
export async function taskRepo(db: Db, task: Pick<TaskRow, "requester_id" | "repo_id">) {
  return task.repo_id ? accessibleRepo(db, task.requester_id, task.repo_id) : null;
}

/** Repositories in the TLAs that this person may start chats against. */
export async function reposForUser(db: Db, userId: string): Promise<Repo[]> {
  const { rows } = await db.query<RepoRow>(
    `SELECT ${COLUMNS} FROM repos r JOIN tlas t ON t.id = r.tla_id
     WHERE r.active AND t.active AND ${USER_MAY_USE_TLA}
     ORDER BY (t.owner_user_id IS NOT NULL), t.key, lower(r.name)`,
    [userId],
  );
  return rows.map(mapRepo);
}

/** The teams this person may use, each with its repositories. */
export async function catalogForUser(db: Db, userId: string): Promise<CatalogTla[]> {
  const { rows } = await db.query<TlaRow>(
    `SELECT t.* FROM tlas t WHERE t.active AND ${USER_MAY_USE_TLA}
     ORDER BY (t.owner_user_id IS NOT NULL), t.key`,
    [userId],
  );
  const repos = await reposForUser(db, userId);
  return rows.map((row) => ({
    ...mapTla(row),
    repos: repos.filter((repo) => repo.tlaId === row.id),
  }));
}

/** Every one as it is now. Throws when the catalog no longer has it as the request named it. */
export async function checkSources(db: Db, user: string, sources: (Repo | ChatSource)[]) {
  const accessible: Repo[] = [];
  for (const item of sources) {
    const repo = await accessibleRepo(db, user, item.id);
    if (
      !repo ||
      repo.tlaId !== item.tlaId ||
      repo.slug !== item.slug ||
      repo.tlaKey !== ("revision" in item ? item.tla : item.tlaKey) ||
      repo.name !== ("revision" in item ? item.repo : item.name) ||
      repo.scmProvider !== ("revision" in item ? item.revision.provider : item.scmProvider)
    )
      throw new StoreError("conflict", "Repository access changed. Review your selection.");
    accessible.push(repo);
  }
  return accessible;
}
