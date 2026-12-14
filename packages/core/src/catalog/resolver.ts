/**
 * Repo resolution. The rule from the product spec: start straight away only when
 * the request clearly names both the TLA and the repo; otherwise offer likely
 * candidates for a one-step confirmation.
 *
 * "Clearly names" is decided by code, not by a model, so it is predictable:
 *   - explicit hints (`--tla PAY --repo ledger-api`), or
 *   - a full provider slug or URL in the text (`acme/ledger-api`), or
 *   - `PAY/ledger-api` in the text, or
 *   - the TLA (its key in upper case, or its name) and one of its repos (name or
 *     alias) both appearing as whole words, or
 *   - a repo name or alias appearing as a whole word when it belongs to exactly
 *     one repo the user can use (and no other repo is named), since then the TLA
 *     adds nothing. Very short names are left out: they are too easily ordinary words.
 * Names are matched loosely ("payments api" and "PaymentsAPI" both name payments-api).
 *
 * When the text is not explicit, a model ranks the candidates and says whether it
 * is confident in its first pick (the task can only mean that repo). A confident
 * pick starts straight away; anything less is offered for confirmation.
 */

import type { InputOption, Repo } from "../domain";

export interface ResolveInput {
  prompt: string;
  tlaHint?: string | undefined;
  repoHint?: string | undefined;
}

export interface RepoCandidate {
  repo: Repo;
  score: number;
  reason: string;
  /** Set by the model ranker on its first pick when the task can only mean that repo. */
  confident?: boolean;
}

export type Resolution =
  | { kind: "resolved"; repo: Repo; reason: string }
  | { kind: "candidates"; candidates: RepoCandidate[]; note: string }
  | { kind: "none"; note: string };

export interface Catalog {
  repos: readonly Repo[];
  /** TLA key -> display name, so "the Payments ledger repo" can match. */
  tlaNames: ReadonlyMap<string, string>;
}

export type Ranker = (prompt: string, repos: readonly Repo[]) => Promise<RepoCandidate[]>;

const MAX_CANDIDATES = 4;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-token match: `ledger` matches "the ledger repo" but not "ledgers-v2". */
function mentions(text: string, token: string, caseSensitive = false): boolean {
  if (token.length === 0) return false;
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_.-])${escapeRegExp(token)}(?![A-Za-z0-9_-])`,
    caseSensitive ? "" : "i",
  );
  return pattern.test(text);
}

/**
 * Like `mentions`, but separators in a name are optional or interchangeable:
 * `payments-api` matches "payments api", "payments_api" and "PaymentsAPI".
 */
function mentionsLoosely(text: string, name: string): boolean {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return false;
  const body = parts.map(escapeRegExp).join("[\\s._-]?");
  return new RegExp(`(?<![A-Za-z0-9_.-])${body}(?![A-Za-z0-9_-])`, "i").test(text);
}

function repoNames(repo: Repo): string[] {
  return [repo.name, ...repo.aliases];
}

function matchesName(repo: Repo, name: string): boolean {
  const wanted = name.toLowerCase();
  return (
    repoNames(repo).some((candidate) => candidate.toLowerCase() === wanted) ||
    repo.slug.toLowerCase() === wanted ||
    repo.slug.toLowerCase().endsWith(`/${wanted}`)
  );
}

function matchesTla(repo: Repo, tla: string, catalog: Catalog): boolean {
  const wanted = tla.toLowerCase();
  return (
    repo.tlaKey.toLowerCase() === wanted ||
    catalog.tlaNames.get(repo.tlaKey)?.toLowerCase() === wanted
  );
}

export function label(repo: Repo): string {
  return `${repo.tlaKey}/${repo.name}`;
}

/** Apply `--tla` / `--repo` style hints. Null when no hints were given. */
function resolveHints(
  input: ResolveInput,
  catalog: Catalog,
): Exclude<Resolution, { kind: "none" }> | null {
  let tla = input.tlaHint?.trim();
  let name = input.repoHint?.trim();
  if (name?.includes("/") && !tla) {
    // "PAY/ledger-api" given as the repo hint.
    const [first, ...rest] = name.split("/");
    if (first && catalog.repos.some((repo) => matchesTla(repo, first, catalog))) {
      tla = first;
      name = rest.join("/");
    }
  }
  if (!tla && !name) return null;

  let pool = [...catalog.repos];
  if (tla) pool = pool.filter((repo) => matchesTla(repo, tla, catalog));
  if (!name) {
    if (pool.length === 0) {
      return { kind: "candidates", candidates: [], note: `No TLA "${tla}" that you can use.` };
    }
    return null; // TLA only: narrows the pool, handled by the caller.
  }
  const hits = pool.filter((repo) => matchesName(repo, name));
  if (hits.length === 1 && hits[0]) {
    return { kind: "resolved", repo: hits[0], reason: "named explicitly" };
  }
  if (hits.length > 1) {
    return {
      kind: "candidates",
      candidates: hits.map((repo) => ({ repo, score: 10, reason: `named "${name}"` })),
      note: `"${name}" exists in more than one TLA.`,
    };
  }
  return {
    kind: "candidates",
    candidates: [],
    note: `No repo "${name}"${tla ? ` in ${tla}` : ""} that you can use.`,
  };
}

/** Explicit references inside free text. Null when the text is not explicit. */
function resolveFromText(prompt: string, catalog: Catalog): Repo | null {
  // A full slug or URL identifies the repo on its own.
  const bySlug = catalog.repos.filter((repo) => mentions(prompt, repo.slug));
  if (bySlug.length === 1 && bySlug[0]) return bySlug[0];

  // KEY/name.
  for (const match of prompt.matchAll(/(?<![A-Za-z0-9])([A-Za-z]{3})\s*\/\s*([A-Za-z0-9._-]+)/g)) {
    const [, key, name] = match;
    if (!key || !name) continue;
    const hits = catalog.repos.filter(
      (repo) => repo.tlaKey.toLowerCase() === key.toLowerCase() && matchesName(repo, name),
    );
    if (hits.length === 1 && hits[0]) return hits[0];
  }

  // TLA and repo both named as words. Keys must be upper case: "pay", "ops" and
  // "app" are ordinary English.
  const pairs = catalog.repos.filter((repo) => {
    const tlaName = catalog.tlaNames.get(repo.tlaKey);
    const tlaNamed =
      mentions(prompt, repo.tlaKey, true) || (tlaName ? mentions(prompt, tlaName) : false);
    return tlaNamed && repoNames(repo).some((name) => mentions(prompt, name));
  });
  if (pairs.length === 1 && pairs[0]) return pairs[0];

  // A repo name on its own, when it can only mean one repo.
  const named = catalog.repos.filter((repo) =>
    repoNames(repo).some((name) => isDistinctiveName(name) && mentionsLoosely(prompt, name)),
  );
  if (named.length === 1 && named[0]) return named[0];
  return null;
}

/** Long enough, and not a filler word, to count as naming a repo without its TLA. */
function isDistinctiveName(name: string): boolean {
  return name.length >= 4 && !STOPWORDS.has(name.toLowerCase());
}

const STOPWORDS = new Set([
  "that",
  "this",
  "with",
  "from",
  "have",
  "when",
  "should",
  "into",
  "there",
  "their",
  "which",
  "would",
  "could",
  "about",
  "please",
  "make",
  "need",
  "want",
  "repo",
  "repository",
  "code",
  "change",
  "update",
  "also",
  "then",
  "them",
  "they",
  "does",
  "some",
  "more",
]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 4 && !STOPWORDS.has(word)),
  );
}

/** A cheap, deterministic ranking. Used alone, or as the fallback for the model ranker. */
export function rankLexical(prompt: string, catalog: Catalog): RepoCandidate[] {
  const promptWords = words(prompt);
  const ranked = catalog.repos.map((repo): RepoCandidate => {
    let score = 0;
    const reasons: string[] = [];
    const tlaName = catalog.tlaNames.get(repo.tlaKey);
    if (mentions(prompt, repo.name)) {
      score += 5;
      reasons.push(`mentions "${repo.name}"`);
    } else {
      const alias = repo.aliases.find((candidate) => mentions(prompt, candidate));
      if (alias) {
        score += 4;
        reasons.push(`mentions "${alias}"`);
      }
    }
    if (mentions(prompt, repo.tlaKey, true) || (tlaName && mentions(prompt, tlaName))) {
      score += 3;
      reasons.push(`mentions ${repo.tlaKey}`);
    }
    const overlap = [...words(`${repo.description} ${repo.name}`)].filter((word) =>
      promptWords.has(word),
    );
    if (overlap.length > 0) {
      score += Math.min(overlap.length, 6) * 0.5;
      reasons.push(`related: ${overlap.slice(0, 3).join(", ")}`);
    }
    return { repo, score, reason: reasons.join("; ") || "no direct match" };
  });
  return ranked.sort((a, b) => b.score - a.score || label(a.repo).localeCompare(label(b.repo)));
}

export async function resolveRepo(
  input: ResolveInput,
  catalog: Catalog,
  ranker?: Ranker,
): Promise<Resolution> {
  if (catalog.repos.length === 0) {
    return { kind: "none", note: "You do not have access to any repositories." };
  }

  const hinted = resolveHints(input, catalog);
  if (hinted && (hinted.kind === "resolved" || hinted.candidates.length > 0)) return hinted;

  const tla = input.tlaHint?.trim();
  const pool: Catalog = tla
    ? { ...catalog, repos: catalog.repos.filter((repo) => matchesTla(repo, tla, catalog)) }
    : catalog;
  const searchIn = pool.repos.length > 0 ? pool : catalog;

  if (!hinted) {
    const explicit = resolveFromText(input.prompt, searchIn);
    if (explicit) return { kind: "resolved", repo: explicit, reason: "named in the request" };
  }
  if (!hinted && searchIn.repos.length === 1 && searchIn.repos[0]) {
    return {
      kind: "resolved",
      repo: searchIn.repos[0],
      reason: "the only repository to choose from",
    };
  }

  let ranked = rankLexical(input.prompt, searchIn);
  if (ranker && searchIn.repos.length > 1) {
    try {
      // Keep the model's prompt bounded on a large catalog.
      const shortlist = ranked.slice(0, 60).map((candidate) => candidate.repo);
      const modelRanked = await ranker(input.prompt, shortlist);
      const top = modelRanked[0];
      if (!hinted && top?.confident) {
        return { kind: "resolved", repo: top.repo, reason: top.reason || "clearly meant" };
      }
      if (modelRanked.length > 0) {
        const seen = new Set(modelRanked.map((candidate) => candidate.repo.id));
        ranked = [...modelRanked, ...ranked.filter((candidate) => !seen.has(candidate.repo.id))];
      }
    } catch {
      // Ranking is a convenience; the lexical order still gives usable candidates.
    }
  }

  const note =
    hinted?.kind === "candidates"
      ? hinted.note
      : "The request does not clearly name a TLA and repository.";
  return { kind: "candidates", candidates: ranked.slice(0, MAX_CANDIDATES), note };
}

export interface RepoConfirmationDetails {
  note: string;
  candidates: { option: string; tla: string; repo: string; slug: string; reason: string }[];
}

export function buildRepoConfirmation(
  candidates: readonly RepoCandidate[],
  note: string,
): { question: string; options: InputOption[]; details: RepoConfirmationDetails } {
  const options = candidates.map((candidate, index) => ({
    id: String(index + 1),
    label: label(candidate.repo),
    description: [candidate.repo.description, candidate.reason].filter(Boolean).join(" — "),
  }));
  const lines = options.map(
    (option) =>
      `  ${option.id}. ${option.label}${option.description ? `  (${option.description})` : ""}`,
  );
  const question = [
    note,
    candidates.length > 0
      ? "Which repository should this run in?"
      : "Which repository should this run in? Reply with TLA/repo.",
    ...lines,
    candidates.length > 0 ? "Reply with a number, or with TLA/repo for a different one." : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    question,
    options,
    details: {
      note,
      candidates: candidates.map((candidate, index) => ({
        option: String(index + 1),
        tla: candidate.repo.tlaKey,
        repo: candidate.repo.name,
        slug: candidate.repo.slug,
        reason: candidate.reason,
      })),
    },
  };
}

/** Turn the user's confirmation into a repo, or null if it names nothing we know. */
export function applyRepoConfirmation(
  details: RepoConfirmationDetails,
  answer: { choice?: string | undefined; text?: string | undefined },
  catalog: Catalog,
): Repo | null {
  const pick = answer.choice ?? answer.text?.trim();
  if (!pick) return null;
  const chosen = details.candidates.find((candidate) => candidate.option === pick);
  if (chosen) {
    return (
      catalog.repos.find((repo) => repo.tlaKey === chosen.tla && repo.name === chosen.repo) ?? null
    );
  }
  const hinted = resolveHints({ prompt: "", repoHint: pick }, catalog);
  if (hinted?.kind === "resolved") return hinted.repo;
  return resolveFromText(pick, catalog);
}
