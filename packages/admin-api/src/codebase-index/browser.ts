/** The index for people: every name with the lines that have it, in pages. */

import { IndexReader, KINDS } from "@af/codebase-index";
import type { CodePlace, SharedKind } from "@af/core";
import { listOf, PAGE, patterns, type Listed } from "../http";

export type Role = "provides" | "uses";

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

export interface OwnName extends CodeLink {
  role: Role;
}

export interface NameRow extends NameId {
  name: string;
  /** How many repositories have it in their code. */
  repositories: number;
  /** One of them. If there is only one, it is all that there is to know. */
  one: string;
  /** Different details that the code has it with. Those of a package are its versions. */
  versions: number;
}

export interface NameOverview extends NameId {
  name: string;
  repositories: number;
  /** The versions or the like that it is used with, and how many repositories have each. */
  versions: { detail: string; count: number }[];
}

/** A name in the code of one repository. */
export type NamePlace = OwnName & { repository: string };

const VERSIONS = 40;

const LINK = "l.kind,l.key,l.name,l.detail,l.places,l.files";

export class IndexBrowser extends IndexReader {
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
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((row) => ({ ...asLink(row), role: row.role })),
      };
    });
  }

  /** The names in the code, those that most repositories have first. */
  all({
    kind,
    text,
    skip,
    most = PAGE,
  }: {
    kind?: SharedKind;
    text?: string;
    skip: number;
    most?: number;
  }): Promise<Listed<NameRow>> {
    const words = patterns(text);
    return this.read(async (db) => {
      const { rows } = await db.query<NameRow & { total: number }>(
        `WITH ${
          // All spellings of a name count, also those that the text is not in.
          words.length
            ? `fitting AS MATERIALIZED (SELECT DISTINCT kind,key FROM links
                 WHERE ($1::text IS NULL OR kind=$1) AND name ILIKE ALL ($2::text[])),`
            : ""
        }
         names AS (SELECT kind,key,
             (array_agg(name ORDER BY files DESC,name))[1] AS name,
             count(DISTINCT repository_id)::int AS repositories,min(repository_id) AS one,
             count(DISTINCT detail) FILTER (WHERE role='uses' AND detail<>'')::int AS versions
           FROM links ${words.length ? "JOIN fitting USING (kind,key)" : ""}
           WHERE ($1::text IS NULL OR kind=$1) AND $2::text[] IS NOT NULL
           GROUP BY kind,key)
         SELECT *,count(*) OVER ()::int AS total FROM names
         ORDER BY repositories DESC,kind,key LIMIT $3 OFFSET $4`,
        [kind ?? null, words, most, skip],
      );
      return listOf(rows);
    });
  }

  /** What is known of one name. Undefined: no repository has it. */
  name({ kind, key }: NameId): Promise<NameOverview | undefined> {
    return this.read(async (db) => {
      const { rows: written } = await db.query<{ name: string; repositories: number }>(
        `SELECT name,(SELECT count(DISTINCT repository_id)::int FROM links
             WHERE kind=$1 AND key=$2) AS repositories
         FROM links WHERE kind=$1 AND key=$2 GROUP BY name ORDER BY count(*) DESC,name LIMIT 1`,
        [kind, key],
      );
      if (!written[0]) return;
      const { rows: versions } = await db.query<{ detail: string; count: number }>(
        `SELECT detail,count(DISTINCT repository_id)::int AS count FROM links
         WHERE kind=$1 AND key=$2 AND role='uses' AND detail<>'' GROUP BY detail
         ORDER BY count DESC,detail LIMIT ${VERSIONS}`,
        [kind, key],
      );
      return { kind, key, ...written[0], versions };
    });
  }

  /** The repositories that have a name, and where their code has it. */
  places(
    { kind, key }: NameId,
    { text, version, skip }: { text?: string; version?: string; skip: number },
  ): Promise<Listed<NamePlace>> {
    return this.read(async (db) => {
      const { rows } = await db.query<NamePlace & { total: number }>(
        `SELECT l.repository_id AS repository,l.role,${LINK},count(*) OVER ()::int AS total
         FROM links l JOIN repositories r ON r.id=l.repository_id
         WHERE l.kind=$1 AND l.key=$2 AND (r.slug||' '||l.detail||' '||l.name) ILIKE ALL ($3::text[])
           AND ($4::text IS NULL OR (l.role='uses' AND l.detail=$4))
         ORDER BY l.role,l.files DESC,r.slug,l.detail LIMIT ${PAGE} OFFSET $5`,
        [kind, key, patterns(text), version ?? null, skip],
      );
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((row) => ({
          repository: row.repository,
          role: row.role,
          ...asLink(row),
        })),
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
