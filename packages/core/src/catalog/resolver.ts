import type { InputOption, Repo } from "../domain";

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

/** Older queued tasks and outstanding questions can still need an explicit choice. */
export interface RepoConfirmationDetails {
  candidates: { option: string; tla: string; repo: string }[];
}

export function buildRepoConfirmation(
  repos: readonly Repo[],
  note: string,
): { question: string; options: InputOption[]; details: RepoConfirmationDetails } {
  const choices = repos.slice(0, 4);
  const options = choices.map((repo, index) => ({
    id: String(index + 1),
    label: label(repo),
    description: repo.description,
  }));
  return {
    question: [
      note,
      "Which repository should this run in?",
      ...options.map((option) => `  ${option.id}. ${option.label}`),
      "Reply with a number or TLA/repo.",
    ].join("\n"),
    options,
    details: {
      candidates: choices.map((repo, index) => ({
        option: String(index + 1),
        tla: repo.tlaKey,
        repo: repo.name,
      })),
    },
  };
}

export function applyRepoConfirmation(
  details: RepoConfirmationDetails,
  answer: { choice?: string | undefined; text?: string | undefined },
  repos: readonly Repo[],
): Repo | null {
  const pick = answer.choice ?? answer.text?.trim();
  if (!pick) return null;
  const chosen = details.candidates.find((candidate) => candidate.option === pick);
  if (chosen) {
    return repos.find((repo) => repo.tlaKey === chosen.tla && repo.name === chosen.repo) ?? null;
  }
  return resolveRepo(repos, pick);
}
