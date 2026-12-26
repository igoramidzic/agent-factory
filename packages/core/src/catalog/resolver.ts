import type { Repo } from "../domain";

export type RepoName = Pick<Repo, "name" | "tlaKey" | "slug" | "aliases">;
export function label(repo: RepoName): string {
  return `${repo.tlaKey}/${repo.name}`;
}

/** Look up an explicit selection in the requester's catalog. Never inspect task text. */
export function resolveRepo<T extends RepoName>(
  repos: readonly T[],
  selection: string,
  tla?: string,
): T | null {
  const wanted = selection.trim().toLowerCase();
  if (!wanted) return null;
  const area = tla?.trim().toLowerCase();
  const pool = area ? repos.filter((repo) => repo.tlaKey.toLowerCase() === area) : repos;

  // A picker sends the catalog key and name. An alias must never shadow that pair.
  const named = pool.filter((repo) => (area ? repo.name : label(repo)).toLowerCase() === wanted);
  if (named.length) return named.length === 1 ? named[0]! : null;

  const matches = pool.filter((repo) =>
    [repo.name, repo.slug, ...repo.aliases].some((name) => name.toLowerCase() === wanted),
  );
  return matches.length === 1 ? matches[0]! : null;
}
