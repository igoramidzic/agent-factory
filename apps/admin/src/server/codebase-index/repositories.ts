/** The repositories of the index: the list of them, and all that a page says about one. */

import type { CodePlace, SharedKind } from "@af/core";
import type { Database } from "../database";
import { NotFound, PAGE, patterns, type Listed } from "../http";
import type { CodeLink, IndexBrowser, Role, Side, TiedBy } from "./browser";
import type { Catalog, RepositoryRef } from "./catalog";

/**
 * Where a repository stands. `failed`: the last tries to read it failed, and what was read before
 * still holds. `waiting`: it changed since, or an older analysis read it. `empty`: it has no commits.
 */
export const REPOSITORY_STATES = ["current", "waiting", "unread", "failed", "empty"] as const;
export type RepositoryState = (typeof REPOSITORY_STATES)[number];
export const REPOSITORY_SORTS = ["usedBy", "uses", "name", "files", "read"] as const;
export type RepositorySort = (typeof REPOSITORY_SORTS)[number];

export interface RepositoryRow extends RepositoryRef {
  /** What it is, in one or a few sentences. */
  about: string;
  languages: string[];
  files: number;
  state: RepositoryState;
  readAt: Date | null;
  failure: string | null;
  /** How many repositories it uses, and how many use it. */
  uses: number;
  usedBy: number;
}

export interface RepositoryDetail extends RepositoryRow {
  description: string;
  summary: string;
  /** The start of its README. */
  readme: string;
  topics: string[];
  branch: string | null;
  owners: string[];
  /** What its team says in a catalog file. */
  owner: string | null;
  system: string | null;
  lifecycle: string | null;
  frameworks: string[];
  /** When it was last known that nothing changed since it was read. */
  asOf: Date | null;
  attempts: number;
  attemptedAt: Date | null;
  names: { role: Role; kind: SharedKind; count: number }[];
  /** The repositories that share the most names with it, for the picture of its surroundings. */
  nearest: Record<Side, { repository: RepositoryRef; names: number; first: CodeLink }[]>;
}

export interface LinkedRow extends Omit<TiedBy, "repository"> {
  repository: RepositoryRef;
}

/** A repository that a change can reach, by the surest of the names that lead there. */
export interface ReachedRow {
  repository: RepositoryRef;
  /** 1: it uses the repository itself. Others build in what those before them build in. */
  step: number;
  /** The one before it. Null for the first step. */
  through: RepositoryRef | null;
  kind: SharedKind;
  key: string;
  name: string;
  detail: string;
  place: CodePlace | null;
}

const NEAREST = 5;
/** More than a company has. */
const ALL = { most: 100_000, links: 1 };

const STATE = `CASE WHEN r.failure IS NOT NULL THEN 'failed' WHEN r.head IS NULL THEN 'empty'
  WHEN r.read_at IS NULL THEN 'unread'
  WHEN r.read_head IS DISTINCT FROM r.head
    OR r.version<(SELECT max(version) FROM repositories) THEN 'waiting'
  ELSE 'current' END`;
const ROW = `r.id,r.provider,r.slug,r.sha,r.failure,r.read_at AS "readAt",
  coalesce(nullif(r.summary,''),nullif(r.description,''),
    split_part(coalesce(r.facts->>'readme',''),E'\\n',1)) AS about,
  coalesce(r.facts->'languages','[]') AS languages,coalesce((r.facts->>'files')::int,0) AS files,
  coalesce(t.uses,0) AS uses,coalesce(t."usedBy",0) AS "usedBy",${STATE} AS state`;
const FROM = `repositories r LEFT JOIN unnest($1::bigint[],$2::int[],$3::int[])
  AS t(id,uses,"usedBy") ON t.id=r.id`;
const ORDER: Record<RepositorySort, string> = {
  usedBy: `coalesce(t."usedBy",0) DESC,coalesce(t.uses,0) DESC`,
  uses: `coalesce(t.uses,0) DESC,coalesce(t."usedBy",0) DESC`,
  name: `lower(r.slug)`,
  files: `coalesce((r.facts->>'files')::int,0) DESC`,
  read: `r.read_at DESC NULLS LAST`,
};

const counts = ({ ids, uses, usedBy }: Catalog) => [
  ids,
  ids.map((id) => uses.get(id)?.size ?? 0),
  ids.map((id) => usedBy.get(id)?.size ?? 0),
];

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
  catalog: Catalog,
  { text, group, language, state, sort = "usedBy", skip }: RepositoryFilter,
): Promise<Listed<RepositoryRow>> {
  return database.read("index", async (db) => {
    const { rows } = await db.query<RepositoryRow & { total: number }>(
      `SELECT ${ROW},count(*) OVER ()::int AS total FROM ${FROM}
       WHERE (r.slug||' '||r.description||' '||r.summary||' '||array_to_string(r.topics,' '))
           ILIKE ALL ($4::text[])
         AND ($5::text IS NULL OR starts_with(lower(r.slug),lower($5)||'/'))
         AND ($6::text IS NULL OR r.facts->'languages' ? $6)
         AND ($7::text IS NULL OR ${STATE}=$7)
       ORDER BY ${ORDER[sort]},r.slug,r.id LIMIT ${PAGE} OFFSET $8`,
      [...counts(catalog), patterns(text), group ?? null, language ?? null, state ?? null, skip],
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...row }) => row) };
  });
}

export interface FoundRepository {
  id: string;
  provider: RepositoryRef["provider"];
  slug: string;
  usedBy: number;
}

/** Repositories by a part of their path. Those that have it in their own name come first. */
export function findRepositories(
  database: Database,
  catalog: Catalog,
  text: string | undefined,
  most: number,
): Promise<FoundRepository[]> {
  return database.read("index", async (db) => {
    const { rows } = await db.query<FoundRepository>(
      `SELECT r.id,r.provider,r.slug,coalesce(t."usedBy",0) AS "usedBy" FROM ${FROM}
       WHERE r.slug ILIKE ALL ($4::text[])
       ORDER BY regexp_replace(r.slug,'^.*/','') ILIKE ALL ($4::text[]) DESC,
         coalesce(t."usedBy",0) DESC,length(r.slug),r.slug,r.id LIMIT $5`,
      [...counts(catalog), patterns(text), most],
    );
    return rows;
  });
}

export async function describeRepository(
  database: Database,
  browser: IndexBrowser,
  catalog: Catalog,
  id: string,
): Promise<RepositoryDetail> {
  const { row, names } = await database.read("index", async (db) => {
    const { rows } = await db.query<Omit<RepositoryDetail, "names" | "nearest">>(
      `SELECT ${ROW},r.description,r.summary,coalesce(r.facts->>'readme','') AS readme,r.topics,
         r.branch,coalesce(r.facts->'owners','[]') AS owners,r.facts->>'owner' AS owner,
         r.facts->>'system' AS system,r.facts->>'lifecycle' AS lifecycle,
         coalesce(r.facts->'frameworks','[]') AS frameworks,r.attempts,
         r.attempted_at AS "attemptedAt",
         CASE WHEN r.read_head=r.head THEN r.listed_at ELSE r.read_at END AS "asOf"
       FROM ${FROM} WHERE r.id=$4`,
      [...counts(catalog), id],
    );
    const { rows: names } = await db.query<RepositoryDetail["names"][number]>(
      `SELECT role,kind,count(*)::int AS count FROM links WHERE repository_id=$1
       GROUP BY role,kind ORDER BY role,count DESC`,
      [id],
    );
    return { row: rows[0], names };
  });
  if (!row) throw new NotFound("The index has no such repository. A run may have removed it.");
  const nearest = async (side: Side) =>
    (await linked(browser, catalog, id, { side, skip: 0, most: NEAREST, names: 1 })).rows.map(
      ({ repository, count, names }) => ({
        repository,
        names: count,
        first: names[0]![side === "uses" ? "provided" : "used"],
      }),
    );
  const [uses, usedBy] = await Promise.all([nearest("uses"), nearest("usedBy")]);
  return { ...row, names, nearest: { uses, usedBy } };
}

/** The repositories that one uses or that use it, those with the most names in common first. */
export async function linked(
  browser: IndexBrowser,
  catalog: Catalog,
  id: string,
  {
    side,
    text,
    other,
    skip,
    most = PAGE / 2,
    names = 4,
  }: {
    side: Side;
    text?: string;
    /** Only this one, with all of its names. */
    other?: string;
    skip: number;
    most?: number;
    names?: number;
  },
): Promise<Listed<LinkedRow>> {
  const words = (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const all = [...(catalog[side].get(id) ?? [])]
    .flatMap(([other, count]) => {
      const repository = catalog.repositories.get(other);
      return repository ? [{ repository, count }] : [];
    })
    .filter(({ repository }) =>
      other
        ? repository.id === other
        : words.every((word) => repository.slug.toLowerCase().includes(word)),
    )
    .sort((a, b) => b.count - a.count || a.repository.slug.localeCompare(b.repository.slug));
  const page = all.slice(skip, skip + most);
  const found = await browser.linked(
    id,
    side,
    page.map(({ repository }) => repository.id),
    other ? ALL.most : names,
  );
  return {
    total: all.length,
    rows: found.flatMap(({ repository: other, ...tied }) => {
      const repository = catalog.repositories.get(other);
      return repository ? [{ repository, ...tied }] : [];
    }),
  };
}

/** All repositories that a change of this one can reach, the nearest first. */
export async function reached(
  browser: IndexBrowser,
  { ids, repositories }: Catalog,
  id: string,
): Promise<ReachedRow[]> {
  const found = await browser.dependents(id, ids, ALL);
  if (!found) throw new NotFound("The index has no such repository. A run may have removed it.");
  const steps = new Map<string, number>();
  const row = (
    to: string,
    through: string | undefined,
    link: { kind: SharedKind; name: string; detail: string; place?: CodePlace } | undefined,
  ): Omit<ReachedRow, "key">[] => {
    const step = through ? (steps.get(through) ?? 1) + 1 : 1;
    steps.set(to, step);
    const repository = repositories.get(to);
    if (!repository || !link) return [];
    const { kind, name, detail, place = null } = link;
    const before = through ? (repositories.get(through) ?? null) : null;
    return [{ repository, step, through: before, kind, name, detail, place }];
  };
  const rows = [
    ...found.direct.repositories.flatMap((entry) =>
      row(entry.repository, undefined, entry.links[0]),
    ),
    ...found.indirect.repositories.flatMap((entry) =>
      row(entry.repository, entry.through, entry.link),
    ),
  ];
  const keys = await browser.keys(
    rows.map(({ repository, kind, name, detail }) => ({
      ...{ repository: repository.id, kind, name, detail },
    })),
  );
  // A run may just have taken the name away. Its page says so then.
  return rows.map((row, index) => ({ ...row, key: keys[index] ?? row.name }));
}
