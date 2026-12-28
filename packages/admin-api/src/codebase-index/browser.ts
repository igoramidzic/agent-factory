/** The index for people: every link with its evidence, in pages. */

import { COMMON, IndexReader, isWeak, rangesOf } from "@af/codebase-index";
import type { CodePlace, SharedKind } from "@af/core";
import type { Query } from "../database";
import { PAGE, patterns, type Listed } from "../http";

export type Role = "provides" | "uses";
/** Which way the links of a repository go: to those that it uses, or to those that use it. */
export type Side = "uses" | "usedBy";

/** What a name is known by. */
export interface NameId {
  kind: SharedKind;
  key: string;
}

/** A name as one repository has it. */
export interface CodeLink extends NameId {
  /** As it is written there. */
  name: string;
  /** Such as the version of a package. */
  detail: string;
  /** The first of the files that say so. Empty: it only follows from what the repository is called. */
  places: CodePlace[];
  /** How many files say so. */
  files: number;
}

/** The repositories at one end of a name. */
export interface End {
  count: number;
  /** One of them. If there is only one, it is all that there is to know. */
  one: string;
}

/** One repository uses another by so many names. */
export interface Tie {
  user: string;
  provider: string;
  /** How many names of each side do. One endpoint that is used can stand for several. */
  used: number;
  provided: number;
}

/** What ties a repository to one other. */
export interface TiedBy {
  repository: string;
  /** How many names do. */
  count: number;
  /** The first of them, as both have them. */
  names: { used: CodeLink; provided: CodeLink }[];
}

export interface OwnName extends CodeLink {
  role: Role;
  /** The other repositories that provide what this one uses, or use what it provides. */
  others: End | null;
}

export interface SharedNameRow extends NameId {
  name: string;
  provides: End | null;
  uses: End | null;
  /** Different details that the code has it with. Those of a package are its versions. */
  versions: number;
}

/** Where a name comes from: a repository of the index provides it, or none does. */
export const ORIGINS = ["here", "elsewhere"] as const;
export type Origin = (typeof ORIGINS)[number];

export interface NameOverview extends NameId {
  name: string;
  provides: number;
  uses: number;
  /** The versions or the like that it is used with, and how many repositories have each. */
  versions: { detail: string; count: number }[];
  /** So many provide it that it does not count as a link between repositories. */
  common: boolean;
}

export type NameEnd = CodeLink & { repository: string };

/** What says most about how repositories depend on each other comes first. */
const KINDS: SharedKind[] = [
  "package",
  "project",
  "service",
  "topic",
  "endpoint",
  "image",
  "table",
];
const VERSIONS = 40;

/** Keys from one to another, for each of the names `mine` that they mean the same as. */
const RANGES = `e AS MATERIALIZED (SELECT * FROM
  unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::boolean[]) AS e(kind,"from","to",mine,weak))`;
/**
 * The links of a range, looked up one by one: the planner would rather compare all of a kind with
 * all of the ranges.
 */
const within = (role?: Role) => `CROSS JOIN LATERAL (SELECT * FROM links
  WHERE kind=e.kind AND key>=e."from" COLLATE "C" AND key<=e."to" COLLATE "C"
    ${role ? `AND role='${role}'` : ""} OFFSET 0) l`;

/** `names` for `RANGES`. */
function ranges(names: (NameId & { name: string })[]) {
  const all = names.flatMap((entry) =>
    rangesOf(entry).map((range) => ({ ...range, weak: isWeak(entry) })),
  );
  return [
    all.map(({ kind }) => kind),
    all.map(({ from }) => from),
    all.map(({ to }) => to),
    all.map(({ mine }) => mine),
    all.map(({ weak }) => weak),
  ];
}

const LINK = "l.kind,l.key,l.name,l.detail,l.places,l.files";
const idOf = ({ kind, key }: NameId) => kind + " " + key;

export class IndexBrowser extends IndexReader {
  /**
   * Which repositories use which, all of them. Two thousand repositories take a second, so whoever
   * needs this more than once keeps it.
   */
  ties(): Promise<Tie[]> {
    return this.read(async (db) => {
      const { rows: provided } = await db.query<NameId & { repository: string; name: string }>(
        `SELECT repository_id AS repository,kind,key,name FROM links WHERE role='provides'`,
      );
      const names = [...new Map(provided.map((entry) => [idOf(entry), entry])).values()];
      const { rows } = await db.query<Tie>(
        `WITH ${RANGES},
         telling AS MATERIALIZED (SELECT e.kind,e.mine FROM e ${within("provides")}
           GROUP BY e.kind,e.mine HAVING count(DISTINCT l.repository_id)<=${COMMON}),
         ends AS MATERIALIZED (SELECT DISTINCT e.kind,e.mine,l.repository_id AS "user",l.key
           FROM telling JOIN e USING (kind,mine) ${within("uses")})
         SELECT p.provider,ends."user",count(DISTINCT (kind,mine))::int AS provided,
           count(DISTINCT (kind,key))::int AS used
         FROM unnest($6::bigint[],$7::text[],$8::text[],$9::boolean[]) AS p(provider,kind,mine,weak)
           JOIN ends USING (kind,mine)
         WHERE p.provider<>ends."user" GROUP BY 1,2 HAVING bool_or(NOT p.weak)`,
        [
          ...ranges(names),
          provided.map(({ repository }) => repository),
          provided.map(({ kind }) => kind),
          provided.map(({ key }) => key),
          provided.map(isWeak),
        ],
      );
      return rows;
    });
  }

  /** The names that tie a repository to each of these others, which `ties` has found. */
  linked(id: string, side: Side, others: string[], most: number): Promise<TiedBy[]> {
    const [role, other]: Role[] = side === "uses" ? ["uses", "provides"] : ["provides", "uses"];
    return this.read(async (db) => {
      const { rows: own } = await db.query<CodeLink>(
        `SELECT ${LINK} FROM links l WHERE l.repository_id=$1 AND l.role=$2`,
        [id, role],
      );
      const mine = new Map(own.map((entry) => [idOf(entry), entry]));
      const { rows } = await db.query<CodeLink & { repository: string; mine: string; of: number }>(
        `WITH ${RANGES},
         -- Whoever uses a name of its own does not count as one of its providers.
         common AS MATERIALIZED (SELECT e.kind,e.mine FROM e ${within("provides")}
           WHERE l.repository_id<>$6 OR $7='usedBy'
           GROUP BY e.kind,e.mine HAVING count(DISTINCT l.repository_id)>${COMMON}),
         tied AS (SELECT DISTINCT ON (l.repository_id,e.kind,e.mine) l.repository_id AS repository,
             e.mine,e.weak,${LINK}
           FROM e ${within(other)} LEFT JOIN common c ON c.kind=e.kind AND c.mine=e.mine
           WHERE c.kind IS NULL AND l.repository_id=ANY($8::bigint[])
           ORDER BY l.repository_id,e.kind,e.mine,l.files DESC,l.key)
         SELECT * FROM (SELECT *,count(*) OVER (PARTITION BY repository)::int AS of,
             row_number() OVER (PARTITION BY repository
               ORDER BY weak,array_position($9::text[],kind),files DESC,name) AS place
           FROM tied) t WHERE place<=$10 ORDER BY repository,place`,
        [...ranges([...mine.values()]), id, side, others, KINDS, most],
      );
      return others.flatMap((repository) => {
        const names = rows.filter((row) => row.repository === repository);
        if (!names[0]) return [];
        return {
          repository,
          count: names[0].of,
          names: names.map((row) => {
            const [here, there] = [mine.get(idOf({ ...row, key: row.mine }))!, asLink(row)];
            return side === "uses"
              ? { used: here, provided: there }
              : { used: there, provided: here };
          }),
        };
      });
    });
  }

  /** The keys of names that repositories use. `dependents` only says how their code writes them. */
  keys(
    used: { repository: string; kind: SharedKind; name: string; detail: string }[],
  ): Promise<(string | undefined)[]> {
    return this.read(async (db) => {
      const { rows } = await db.query<{ place: number; key: string }>(
        `SELECT DISTINCT ON (e.place) e.place::int,l.key
         FROM unnest($1::bigint[],$2::text[],$3::text[],$4::text[]) WITH ORDINALITY
           AS e(repository,kind,name,detail,place)
           JOIN links l ON l.repository_id=e.repository AND l.role='uses' AND l.kind=e.kind
             AND l.name=e.name AND l.detail=e.detail
         ORDER BY e.place,l.files DESC,l.key`,
        [
          used.map(({ repository }) => repository),
          used.map(({ kind }) => kind),
          used.map(({ name }) => name),
          used.map(({ detail }) => detail),
        ],
      );
      const keys = new Map(rows.map(({ place, key }) => [place, key]));
      return used.map((_, index) => keys.get(index + 1));
    });
  }

  /** The names that a repository provides and uses. */
  own(
    id: string,
    { role, kind, text, skip }: { role?: Role; kind?: SharedKind; text?: string; skip: number },
  ): Promise<Listed<OwnName>> {
    return this.read(async (db) => {
      const { rows } = await db.query<CodeLink & { role: Role; total: number }>(
        `SELECT l.role,${LINK},count(*) OVER ()::int AS total FROM links l
         WHERE l.repository_id=$1 AND l.name ILIKE ALL ($2::text[])
           AND ($3::text IS NULL OR l.role=$3) AND ($4::text IS NULL OR l.kind=$4)
         ORDER BY array_position($5::text[],l.kind),l.files DESC,l.name,l.key,l.role
         LIMIT ${PAGE} OFFSET $6`,
        [id, patterns(text), role ?? null, kind ?? null, KINDS, skip],
      );
      const ends = await this.ends(db, rows, id);
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((row) => ({
          ...asLink(row),
          role: row.role,
          others: ends.get(idOf(row))?.[row.role === "uses" ? "provides" : "uses"] ?? null,
        })),
      };
    });
  }

  /** How many repositories provide and use each of these names. */
  private async ends(db: Query, names: (NameId & { name: string })[], except?: string) {
    const { rows } = await db.query<NameId & End & { role: Role }>(
      `WITH ${RANGES} SELECT e.kind,e.mine AS key,l.role,count(DISTINCT l.repository_id)::int AS count,
         min(l.repository_id) AS one
       FROM e ${within()} WHERE $6::bigint IS NULL OR l.repository_id<>$6
       GROUP BY e.kind,e.mine,l.role`,
      [...ranges(names), except ?? null],
    );
    const ends = new Map<string, Partial<Record<Role, End>>>();
    for (const { role, count, one, ...name } of rows)
      ends.set(idOf(name), { ...ends.get(idOf(name)), [role]: { count, one } });
    return ends;
  }

  /** The names of the index, those that most repositories use first, and how many each origin has. */
  shared({
    kind,
    text,
    from,
    skip,
    most = PAGE,
  }: {
    kind?: SharedKind;
    text?: string;
    /** Without one, both count and both are listed. */
    from?: Origin;
    skip: number;
    most?: number;
  }): Promise<Record<Origin, number> & { rows: SharedNameRow[] }> {
    const words = patterns(text);
    return this.read(async (db) => {
      const { rows } = await db.query<
        Record<Origin, number> & { kind: SharedKind | null; key: string } & {
          name: string;
          versions: number;
        }
      >(
        `WITH ${
          // All spellings of a name count, also those that the text is not in.
          words.length
            ? `fitting AS MATERIALIZED (SELECT DISTINCT kind,key FROM links
                 WHERE ($1::text IS NULL OR kind=$1) AND name ILIKE ALL ($2::text[])),`
            : ""
        }
         names AS (SELECT kind,key,
             (array_agg(name ORDER BY files DESC,name))[1] AS name,
             count(DISTINCT repository_id) FILTER (WHERE role='provides')::int AS provides,
             count(DISTINCT repository_id) FILTER (WHERE role='uses')::int AS uses,
             count(DISTINCT detail) FILTER (WHERE role='uses' AND detail<>'')::int AS versions
           FROM links ${words.length ? "JOIN fitting USING (kind,key)" : ""}
           WHERE ($1::text IS NULL OR kind=$1) AND $2::text[] IS NOT NULL
           GROUP BY kind,key),
         listed AS (SELECT * FROM names WHERE $3::text IS NULL OR (provides>0)=($3='here')
           ORDER BY uses DESC,provides DESC,kind,key LIMIT $4 OFFSET $5)
         -- The numbers come back even if there is nothing to list.
         SELECT here,elsewhere,kind,key,name,versions
         FROM (SELECT count(*) FILTER (WHERE provides>0)::int AS here,
             count(*) FILTER (WHERE provides=0)::int AS elsewhere FROM names) n
           LEFT JOIN listed ON true
         ORDER BY uses DESC,provides DESC,kind,key`,
        [kind ?? null, words, from ?? null, most, skip],
      );
      const { here = 0, elsewhere = 0 } = rows[0] ?? {};
      const listed = rows.flatMap(({ kind, ...row }) => (kind ? [{ ...row, kind }] : []));
      const ends = await this.ends(db, listed);
      return {
        here,
        elsewhere,
        rows: listed.map(({ kind, key, name, versions }) => {
          const { provides = null, uses = null } = ends.get(idOf({ kind, key })) ?? {};
          return { kind, key, name, versions, provides, uses };
        }),
      };
    });
  }

  /** What is known of one name. Undefined: no repository has it. */
  name(name: NameId): Promise<NameOverview | undefined> {
    return this.read(async (db) => {
      const { rows: written } = await db.query<{ name: string }>(
        `SELECT name FROM links WHERE kind=$1 AND key=$2 GROUP BY name
         ORDER BY count(*) DESC,name LIMIT 1`,
        [name.kind, name.key],
      );
      if (!written[0]) return;
      const spelled = { ...name, name: written[0].name };
      const ends = (await this.ends(db, [spelled])).get(idOf(name));
      const { rows: versions } = await db.query<{ detail: string; count: number }>(
        `WITH ${RANGES} SELECT l.detail,count(DISTINCT l.repository_id)::int AS count
         FROM e ${within("uses")} WHERE l.detail<>'' GROUP BY l.detail
         ORDER BY count DESC,l.detail LIMIT ${VERSIONS}`,
        ranges([spelled]),
      );
      const [provides, uses] = [ends?.provides?.count ?? 0, ends?.uses?.count ?? 0];
      return { ...spelled, provides, uses, versions, common: provides > COMMON };
    });
  }

  /** The repositories at one end of a name, and where their code has it. */
  nameEnds(
    name: NameId,
    { role, text, version, skip }: { role: Role; text?: string; version?: string; skip: number },
  ): Promise<Listed<NameEnd>> {
    return this.read(async (db) => {
      const { rows } = await db.query<NameEnd & { total: number }>(
        `WITH ${RANGES} SELECT l.repository_id AS repository,${LINK},count(*) OVER ()::int AS total
         FROM e ${within(role)} JOIN repositories r ON r.id=l.repository_id
         WHERE (r.slug||' '||l.detail||' '||l.name) ILIKE ALL ($6::text[])
           AND ($7::text IS NULL OR l.detail=$7)
         ORDER BY l.files DESC,r.slug,l.key LIMIT ${PAGE} OFFSET $8`,
        [...ranges([{ ...name, name: name.key }]), patterns(text), version ?? null, skip],
      );
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((row) => ({ repository: row.repository, ...asLink(row) })),
      };
    });
  }
}

const asLink = ({ kind, key, name, detail, places, files }: CodeLink): CodeLink => ({
  kind,
  key,
  name,
  detail,
  places,
  files,
});
