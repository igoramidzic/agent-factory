/** The repositories of the index: the list of them, and all that a page says about one. */

import type { SharedKind } from "@af/core";
import type { Database } from "../database";
import { listOf, NotFound, PAGE, patterns, type Listed } from "../http";
import type { Role } from "./browser";
import type { RepositoryRef } from "./catalog";

/**
 * Where a repository stands. `failed`: the last tries to read it failed, and what was read before
 * still holds. `waiting`: it changed since, or an older analysis read it. `empty`: it has no commits.
 */
export const REPOSITORY_STATES = ["current", "waiting", "unread", "failed", "empty"] as const;
export type RepositoryState = (typeof REPOSITORY_STATES)[number];
export const REPOSITORY_SORTS = ["name", "files", "read"] as const;
export type RepositorySort = (typeof REPOSITORY_SORTS)[number];

export interface RepositoryRow extends RepositoryRef {
  /** What it is, in one or a few sentences. */
  about: string;
  languages: string[];
  files: number;
  state: RepositoryState;
  readAt: Date | null;
  failure: string | null;
}

export interface RepositoryDetail extends RepositoryRow {
  description: string;
  summary: string;
  /** The start of its README. */
  readme: string;
  topics: string[];
  owners: string[];
  /** What its team says in a catalog file. */
  owner: string | null;
  system: string | null;
  lifecycle: string | null;
  frameworks: string[];
  attempts: number;
  attemptedAt: Date | null;
  names: { role: Role; kind: SharedKind; count: number }[];
}

const STATE = `CASE WHEN r.failure IS NOT NULL THEN 'failed' WHEN r.head IS NULL THEN 'empty'
  WHEN r.read_at IS NULL THEN 'unread'
  WHEN r.read_head IS DISTINCT FROM r.head
    OR r.version<(SELECT max(version) FROM repositories) THEN 'waiting'
  ELSE 'current' END`;
const ROW = `r.id,r.provider,r.slug,r.sha,r.failure,r.read_at AS "readAt",
  coalesce(nullif(r.summary,''),nullif(r.description,''),
    split_part(coalesce(r.facts->>'readme',''),E'\\n',1)) AS about,
  coalesce(r.facts->'languages','[]') AS languages,coalesce((r.facts->>'files')::int,0) AS files,
  ${STATE} AS state`;
const ORDER: Record<RepositorySort, string> = {
  name: `lower(r.slug)`,
  files: `coalesce((r.facts->>'files')::int,0) DESC`,
  read: `r.read_at DESC NULLS LAST`,
};

export interface RepositoryFilter {
  text?: string;
  group?: string;
  language?: string;
  state?: RepositoryState;
  sort?: RepositorySort;
  skip: number;
}

export function listRepositories(
  database: Database,
  { text, group, language, state, sort = "name", skip }: RepositoryFilter,
): Promise<Listed<RepositoryRow>> {
  return database.read("index", async (db) => {
    const { rows } = await db.query<RepositoryRow & { total: number }>(
      `SELECT ${ROW},count(*) OVER ()::int AS total FROM repositories r
       WHERE (r.slug||' '||r.description||' '||r.summary||' '||array_to_string(r.topics,' '))
           ILIKE ALL ($1::text[])
         AND ($2::text IS NULL OR starts_with(lower(r.slug),lower($2)||'/'))
         AND ($3::text IS NULL OR r.facts->'languages' ? $3)
         AND ($4::text IS NULL OR ${STATE}=$4)
       ORDER BY ${ORDER[sort]},r.slug,r.id LIMIT ${PAGE} OFFSET $5`,
      [patterns(text), group ?? null, language ?? null, state ?? null, skip],
    );
    return listOf(rows);
  });
}

export interface FoundRepository {
  id: string;
  provider: RepositoryRef["provider"];
  slug: string;
}

/** Repositories by a part of their path. Those that have it in their own name come first. */
export function findRepositories(
  database: Database,
  text: string | undefined,
  most: number,
): Promise<FoundRepository[]> {
  return database.read("index", async (db) => {
    const { rows } = await db.query<FoundRepository>(
      `SELECT r.id,r.provider,r.slug FROM repositories r WHERE r.slug ILIKE ALL ($1::text[])
       ORDER BY regexp_replace(r.slug,'^.*/','') ILIKE ALL ($1::text[]) DESC,
         length(r.slug),r.slug,r.id LIMIT $2`,
      [patterns(text), most],
    );
    return rows;
  });
}

export async function describeRepository(
  database: Database,
  id: string,
): Promise<RepositoryDetail> {
  const { row, names } = await database.read("index", async (db) => {
    const { rows } = await db.query<Omit<RepositoryDetail, "names">>(
      `SELECT ${ROW},r.description,r.summary,coalesce(r.facts->>'readme','') AS readme,r.topics,
         coalesce(r.facts->'owners','[]') AS owners,r.facts->>'owner' AS owner,
         r.facts->>'system' AS system,r.facts->>'lifecycle' AS lifecycle,
         coalesce(r.facts->'frameworks','[]') AS frameworks,r.attempts,
         r.attempted_at AS "attemptedAt"
       FROM repositories r WHERE r.id=$1`,
      [id],
    );
    const { rows: names } = await db.query<RepositoryDetail["names"][number]>(
      `SELECT role,kind,count(*)::int AS count FROM links WHERE repository_id=$1
       GROUP BY role,kind ORDER BY role,count DESC`,
      [id],
    );
    return { row: rows[0], names };
  });
  if (!row) throw new NotFound("The index has no such repository. A run may have removed it.");
  return { ...row, names };
}
