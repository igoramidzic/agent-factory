/** The side that reads the index. Every answer is made of the repositories in `ids` alone. */

import type {
  Dependents,
  IndexedState,
  RepositoryDescription,
  RepositoryLink,
  RepositoryNames,
  CodePlace,
  IndexSearch,
  NameReferences,
  SharedKind,
} from "@af/core";
import { transaction } from "@af/db/connection";
import type pg from "pg";
import { ECOSYSTEMS, endpointWords, partsOf, readName, wordsOf } from "./names";
import type { Provider } from "./store";

/** The most one query may take. An answer that comes late helps nobody and holds a connection. */
const QUERY_MS = 8000;
const NO_TABLE = "42P01";
const HITS = 8;
const HIT_FILES = 4;
const HIT_NAMES = 4;
/** The rarest words of a question decide. More of them only take longer. */
const TERMS = 8;
/** Files that are weighed at a time. Where more fit, the words are too common to tell them apart. */
const WEIGHED = 3000;
/** With so many repositories to choose from, those that fit less well are not looked for. */
const ENOUGH = 30;
/** A name that more repositories provide is a common one, and ties nobody together. */
export const COMMON = 5;
/** Linked repositories that are listed, and the names that tie each. */
const NEIGHBOURS = { most: 15, links: 4 };
const DEPENDENTS = { most: 40, links: 2 };
/** What is built into the repositories that use it, so that a change of it goes on from them. */
const PASSED_ON: SharedKind[] = ["package", "image", "project"];
/** How far that is followed. */
const STEPS = 4;
const SAMPLES = 12;
/** Names of one kind that are listed when they are asked for. */
const NAMES = 100;
/** Links of one name that are looked at, and how many of what they lead to is listed. */
const LOOKED_AT = 5000;
const LISTED = 40;
const MENTIONS = 10;

/** A repository of the index, to find out who may read it. */
export interface IndexedRepository {
  id: string;
  provider: Provider;
  hostId: string;
  slug: string;
}

interface Term {
  lexeme: string;
  weight: number;
  /** A word of the question, and not one that was joined from several. */
  part: boolean;
}

const quoted = ({ lexeme }: Term) => `'${lexeme.replace(/['\\]/g, "$&$&")}'`;
const anyOf = (terms: Term[]) => terms.map(quoted).join(" | ");

/** What to look for, the best fit first: all words in names, all words, all but one and so on. */
function* fits(terms: Term[]) {
  yield terms.map((term) => quoted(term) + ":AB").join(" & ");
  for (let most = terms.length; most > 0; most--)
    yield choose(terms.map(quoted), most)
      .map((some) => `(${some.join(" & ")})`)
      .join(" | ");
}

/** Every way to take so many of these. */
function choose<T>(from: T[], count: number): T[][] {
  if (!count) return [[]];
  return from.flatMap((first, index) =>
    choose(from.slice(index + 1), count - 1).map((rest) => [first, ...rest]),
  );
}

const TERMS_TABLE = `terms AS MATERIALIZED (SELECT quote_literal(lexeme)::tsquery AS word,
  (quote_literal(lexeme)||':A')::tsquery AS a,(quote_literal(lexeme)||':BC')::tsquery AS b,weight
  FROM unnest($1::text[],$2::float8[]) AS t(lexeme,weight))`;
/** How well the words of a row fit. Rare ones count more, and so do names over text. */
const fit = (words: string, a: number, b: number) =>
  `(SELECT coalesce(sum(t.weight*CASE WHEN ${words} @@ t.a THEN ${a} WHEN ${words} @@ t.b THEN ${b}
    ELSE 1 END),0) FROM terms t WHERE ${words} @@ t.word)`;
const FILE_FIT = `${fit("words", 3, 2)}*weight`;

/** While the host lists the commit that was read, the index is as new as that list. */
const AS_OF = `CASE WHEN r.read_head=r.head THEN r.listed_at ELSE r.read_at END`;
const LINK = `l.repository_id AS repository,l.role,l.kind,l.key,l.name,l.detail,l.places->0 AS place,l.files`;
type LinkRow = Omit<RepositoryLink, "place"> & { place: CodePlace | null };
/**
 * The links `l` within the ranges `e` of keys, looked up one by one. The planner would rather
 * compare all of a kind with all of the ranges.
 */
const WITHIN = `jsonb_to_recordset($1::jsonb) AS e(kind text,"from" text,"to" text,mine text,weak boolean)
  CROSS JOIN LATERAL (SELECT * FROM links WHERE kind=e.kind AND key>=e."from" COLLATE "C"
    AND key<=e."to" COLLATE "C" AND ($3::text IS NULL OR role=$3) OFFSET 0) l`;

/** The files `f` of these repositories, those whose path or repository has a text. */
const FILES = `(SELECT f.repository_id,f.path,f.names,f.lines,f.weight,f.words
  FROM files f JOIN repositories r ON r.id=f.repository_id
  WHERE f.repository_id=ANY($2::bigint[])
    AND ($3='' OR strpos(lower(f.path),$3)>0 OR strpos(lower(r.slug),$3)>0)) f`;

export class IndexReader {
  constructor(private readonly pool: pg.Pool) {}

  /** Runs queries that give up in time, and that use the indexes whatever the planner guesses. */
  protected read<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    return transaction(this.pool, async (db) => {
      // A row of `repositories` looks small to the planner, but its words are most of it.
      await db.query(
        `SET TRANSACTION READ ONLY; SET LOCAL statement_timeout=${QUERY_MS}; SET LOCAL enable_seqscan=off`,
      );
      return work(db);
    });
  }

  /**
   * Whether there is anything to ask. The job makes the schema and its tables, so they can be
   * missing. One without the other means that this account may not use the schema.
   */
  async ready(): Promise<boolean> {
    try {
      const { rows } = await this.pool.query<{ ready: boolean }>(
        "SELECT EXISTS (SELECT FROM repositories WHERE read_at IS NOT NULL) AS ready",
      );
      return !!rows[0]?.ready;
    } catch (error) {
      if ((error as { code?: unknown }).code !== NO_TABLE) throw error;
      const { rowCount } = await this.pool.query(
        // With that right it would see the tables, so there are none yet.
        `SELECT FROM pg_namespace WHERE nspname=current_setting('search_path')
           AND NOT has_schema_privilege(oid, 'USAGE')`,
      );
      if (!rowCount) return false;
      throw new Error(
        "The codebase index cannot be read: this database user needs USAGE on the schema of its tables, and SELECT on them.",
        { cause: error },
      );
    }
  }

  /** Every repository that was read. */
  async repositories(): Promise<IndexedRepository[]> {
    const { rows } = await this.pool.query<IndexedRepository>(
      `SELECT id,provider,host_id AS "hostId",slug FROM repositories WHERE read_at IS NOT NULL
       ORDER BY listed_at DESC,id`,
    );
    return rows;
  }

  /** Repositories and names that the words of a question are in, the best first. */
  search(question: string, ids: string[]): Promise<IndexSearch> {
    return this.read(async (db) => {
      const { terms, unknown } = await this.terms(db, question, ids);
      const required = terms.filter((term) => term.part);
      if (!required.length) return { hits: [], more: 0, names: [], unknown };
      const weighted = [terms.map((term) => term.lexeme), terms.map((term) => term.weight)];

      // What a repository says about itself, and the file in it that fits best.
      const scores = new Map<string, number>();
      const { rows: told } = await db.query<{ id: string; score: number }>(
        `WITH ${TERMS_TABLE} SELECT id,${fit("about", 4, 4)}*1.5 AS score FROM repositories
         WHERE about @@ $3::tsquery AND id=ANY($4::bigint[])`,
        [...weighted, anyOf(terms), ids],
      );
      const files = new Map<string, number>();
      for (const words of fits(required)) {
        const { rows } = await db.query<{ id: string; score: number }>(
          `WITH ${TERMS_TABLE},
           candidates AS (SELECT repository_id,weight,words FROM files
             WHERE words @@ $3::tsquery AND repository_id=ANY($4::bigint[]) LIMIT ${WEIGHED}),
           weighed AS (SELECT repository_id AS id,${FILE_FIT} AS score FROM candidates),
           best AS (SELECT id,max(score) AS score,count(*) AS found FROM weighed GROUP BY id)
           SELECT id,score*(1+0.5*ln(1+found)/ln(2+coalesce((r.facts->>'files')::int,0))) AS score
           FROM best JOIN repositories r USING (id)`,
          [...weighted, words, ids],
        );
        for (const { id, score } of rows) files.set(id, Math.max(score, files.get(id) ?? 0));
        if (files.size >= ENOUGH) break;
      }
      for (const [id, score] of files) scores.set(id, score);
      for (const { id, score } of told) scores.set(id, score + (scores.get(id) ?? 0));
      const found = [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
      const best = found.slice(0, HITS);

      const { rows: hits } = await db.query<{
        id: string;
        description: string;
        summary: string;
        readme: string | null;
        languages: string[] | null;
        asOf: Date;
        files: { path: string; names: string[]; lines: number[] }[] | null;
      }>(
        `WITH ${TERMS_TABLE}
         SELECT r.id,r.description,r.summary,r.facts->>'readme' AS readme,
           r.facts->'languages' AS languages,${AS_OF} AS "asOf",f.files
         FROM unnest($4::bigint[]) WITH ORDINALITY AS o(id,place) JOIN repositories r USING (id)
         CROSS JOIN LATERAL (SELECT jsonb_agg(best) AS files FROM (
           SELECT path,names,lines FROM files WHERE repository_id=r.id AND words @@ $3::tsquery
           ORDER BY ${FILE_FIT} DESC,length(path),path LIMIT ${HIT_FILES}) best) f
         ORDER BY o.place`,
        [...weighted, anyOf(terms), best],
      );
      const { rows: names } = await db.query<IndexSearch["names"][number]>(
        `SELECT kind,min(name) AS name,(count(*) FILTER (WHERE role='provides'))::int AS provides,
           (count(*) FILTER (WHERE role='uses'))::int AS uses
         FROM links WHERE words @@ $1::tsquery AND repository_id=ANY($2::bigint[])
         GROUP BY kind,key ORDER BY count(*) DESC,length(min(name)),key LIMIT 8`,
        [required.map(quoted).join(" & "), ids],
      );

      const wanted = new Set(partsOf(question));
      return {
        hits: hits.map(({ id, files, ...hit }) => ({
          repository: id,
          about: hit.summary || hit.description || (hit.readme ?? "").split("\n", 2).join(". "),
          languages: hit.languages ?? [],
          asOf: hit.asOf,
          files: (files ?? []).map((file) => ({
            path: file.path,
            names: file.names
              .map((name, index) => ({
                name,
                line: file.lines[index] ?? 1,
                fits: partsOf(name).filter((part) => alike(part, wanted)).length,
              }))
              .filter(({ fits }) => fits)
              .sort((a, b) => b.fits - a.fits)
              .slice(0, HIT_NAMES)
              .map(({ name, line }) => ({ name, line })),
          })),
        })),
        more: found.length - best.length,
        names,
        unknown,
      };
    });
  }

  /** The words of a question as the index has them, the rarest first. */
  private async terms(db: pg.PoolClient, question: string, ids: string[]) {
    const parts = new Set(partsOf(question));
    const { rows } = await db.query<{ word: string; lexeme: string; found: number }>(
      // A word can be in a summary, a topic or the name of a repository alone. The largest
      // repositories have words that only the rows of their files hold.
      `SELECT w.word,l.lexeme,coalesce(
         nullif((SELECT count(*)::int FROM repositories r
           WHERE (r.words @@ quote_literal(l.lexeme)::tsquery
             OR r.about @@ quote_literal(l.lexeme)::tsquery) AND r.id=ANY($2::bigint[])),0),
         (SELECT count(DISTINCT f.repository_id)::int FROM files f
           WHERE f.words @@ quote_literal(l.lexeme)::tsquery AND f.repository_id=ANY($2::bigint[]))
       ) AS found
       FROM unnest($1::text[]) AS w(word) CROSS JOIN LATERAL unnest(to_tsvector('english',w.word)) l`,
      [[...wordsOf(question)], ids],
    );
    const terms = new Map<string, Term>();
    for (const { word, lexeme, found } of rows)
      if (found)
        terms.set(lexeme, {
          lexeme,
          part: parts.has(word) || !!terms.get(lexeme)?.part,
          weight: Math.log(1 + ids.length / found),
        });
    return {
      terms: [...terms.values()].sort((a, b) => b.weight - a.weight).slice(0, TERMS),
      unknown: rows.filter(({ word, found }) => !found && parts.has(word)).map(({ word }) => word),
    };
  }

  /** Which commit of a repository is indexed. Undefined: it is not one of these. */
  private async state(db: pg.PoolClient, id: string, ids: string[]) {
    const { rows } = await db.query<IndexedState>(
      `SELECT r.branch,r.sha,${AS_OF} AS "asOf" FROM repositories r
       WHERE r.id=$1 AND r.id=ANY($2::bigint[])`,
      [id, ids],
    );
    return rows[0];
  }

  /** What one repository is, and which others it is tied to. */
  describe(id: string, ids: string[]): Promise<RepositoryDescription | undefined> {
    return this.read(async (db) => {
      const { rows } = await db.query<
        Pick<
          RepositoryDescription,
          "description" | "summary" | "topics" | "branch" | "sha" | "asOf"
        > & {
          facts: Partial<RepositoryDescription>;
        }
      >(
        `SELECT r.description,r.summary,r.topics,r.branch,r.sha,r.facts,${AS_OF} AS "asOf"
         FROM repositories r WHERE r.id=$1 AND r.id=ANY($2::bigint[])`,
        [id, ids],
      );
      const [row] = rows;
      if (!row) return;
      const { rows: own } = await db.query<Row>(
        `SELECT ${LINK} FROM links l WHERE l.repository_id=$1 ORDER BY l.files DESC,l.key`,
        [id],
      );
      const others = ids.filter((other) => other !== id);
      const [used, provided] = [own.filter(uses), own.filter(provides)];
      const known = await this.providers(db, used, others);
      const shared = await this.providers(db, provided, others);
      const mine = new Map(used.map((entry) => [idOf(entry), entry]));
      const usedHere = await this.neighbours(
        db,
        used.filter((entry) => (known.get(idOf(entry)) ?? 0) <= COMMON),
        "provides",
        others,
      );
      const usedBy = await this.neighbours(
        db,
        provided.filter((entry) => (shared.get(idOf(entry)) ?? 0) < COMMON),
        "uses",
        others,
      );
      const { facts, ...listed } = row;
      return {
        readme: "",
        owners: [],
        languages: [],
        frameworks: [],
        files: 0,
        ...facts,
        ...listed,
        provides: byKind(provided.filter(isFound)),
        uses: {
          count: usedHere.count,
          repositories: usedHere.repositories.map(({ links, ...other }) => ({
            ...other,
            links: links.map((entry) => asLink(mine.get(idOf({ ...entry, key: entry.mine }))!)),
          })),
        },
        usedBy: { count: usedBy.count, repositories: usedBy.repositories },
        outside: byKind(
          used.filter(
            (entry) =>
              (entry.kind === "service" || entry.kind === "topic") && !known.has(idOf(entry)),
          ),
        ),
      };
    });
  }

  /** All names of one kind that a repository provides and uses. */
  async names(id: string, kind: SharedKind, ids: string[]): Promise<RepositoryNames | undefined> {
    return this.read(async (db) => {
      const state = await this.state(db, id, ids);
      if (!state) return;
      const { rows: links } = await db.query<LinkRow>(
        `SELECT ${LINK} FROM links l WHERE l.repository_id=$1 AND l.kind=$2 ORDER BY l.name,l.key`,
        [id, kind],
      );
      const listed = (found: LinkRow[]) => ({
        count: found.length,
        links: found.slice(0, NAMES).map(asLink),
      });
      return {
        ...state,
        provides: listed(links.filter(provides).filter(isFound)),
        uses: listed(links.filter(uses)),
      };
    });
  }

  /** The repositories that a change of this one can reach. */
  async dependents(
    id: string,
    ids: string[],
    limits = DEPENDENTS,
  ): Promise<Dependents | undefined> {
    return this.read(async (db) => {
      const state = await this.state(db, id, ids);
      if (!state) return;
      const { rows: provided } = await db.query<Row>(
        `SELECT ${LINK} FROM links l WHERE l.repository_id=$1 AND l.role='provides'`,
        [id],
      );
      const others = ids.filter((other) => other !== id);
      const shared = await this.providers(db, provided, others);
      const names = provided.filter((entry) => (shared.get(idOf(entry)) ?? 0) < COMMON);
      const direct = await this.neighbours(db, names, "uses", others, limits);
      const waiting = new Set(others);
      const indirect: Dependents["indirect"]["repositories"] = [];
      let last = direct.all;
      for (let step = 0; step < STEPS && last.length; step++) {
        for (const reached of last) waiting.delete(reached);
        const next = await this.passedOn(db, last, [...waiting], ids);
        indirect.push(...next);
        last = next.map(({ repository }) => repository);
      }
      return {
        ...state,
        direct: { count: direct.count, repositories: direct.repositories },
        indirect: { count: indirect.length, repositories: indirect.slice(0, limits.most) },
      };
    });
  }

  /** Which of the waiting repositories build in what these provide, each by its surest link. */
  private async passedOn(db: pg.PoolClient, from: string[], waiting: string[], ids: string[]) {
    const { rows } = await db.query<LinkRow & { through: string }>(
      `WITH provided AS MATERIALIZED (
         SELECT l.kind,l.key,min(l.repository_id) AS through FROM links l
         WHERE l.repository_id=ANY($1::bigint[]) AND l.role='provides' AND l.kind=ANY($4::text[])
         GROUP BY l.kind,l.key),
       telling AS MATERIALIZED (
         SELECT * FROM provided p WHERE (SELECT count(DISTINCT repository_id) FROM links
           WHERE kind=p.kind AND key=p.key AND role='provides'
             AND repository_id=ANY($3::bigint[]))<=${COMMON})
       SELECT * FROM (
         SELECT DISTINCT ON (l.repository_id) p.through,${LINK}
         FROM telling p CROSS JOIN LATERAL (SELECT * FROM links
           WHERE kind=p.kind AND key=p.key AND role='uses' OFFSET 0) l
         WHERE l.repository_id=ANY($2::bigint[])
         ORDER BY l.repository_id,array_position($4::text[],l.kind),l.files DESC,l.key) found
       ORDER BY through,repository`,
      [from, waiting, ids, PASSED_ON],
    );
    return rows.map(({ through, ...row }) => ({
      ...{ repository: row.repository, through },
      link: asLink(row),
    }));
  }

  /** How many of these repositories provide each of these names. */
  private async providers(db: pg.PoolClient, names: Row[], ids: string[]) {
    const { rows } = await db.query<{ kind: SharedKind; key: string; found: number }>(
      `SELECT e.kind,e.mine AS key,count(DISTINCT l.repository_id)::int AS found
       FROM ${WITHIN} WHERE l.repository_id=ANY($2::bigint[]) GROUP BY e.kind,e.mine`,
      [JSON.stringify(names.flatMap(rangesOf)), ids, "provides"],
    );
    return new Map(rows.map((row) => [idOf(row), row.found]));
  }

  /** The repositories on the other end of these names. */
  private async neighbours(
    db: pg.PoolClient,
    names: Row[],
    role: "provides" | "uses",
    ids: string[],
    { most, links } = NEIGHBOURS,
  ) {
    const ranges = names.flatMap((entry) =>
      rangesOf(entry).map((range) => ({ ...range, weak: isWeak(entry) })),
    );
    const { rows } = await db.query<{
      repository: string;
      count: number;
      /** Undefined: it is not among those that are listed. */
      links: (RepositoryLink & { mine: string })[] | null;
    }>(
      `WITH tied AS (SELECT DISTINCT ON (l.repository_id,l.kind,e.mine) e.mine,e.weak,${LINK}
         FROM ${WITHIN} WHERE l.repository_id=ANY($2::bigint[])
         ORDER BY l.repository_id,l.kind,e.mine,l.files DESC),
       counted AS (SELECT repository,count(*)::int AS count,
           row_number() OVER (ORDER BY count(*) DESC,repository) AS place
         FROM tied GROUP BY repository HAVING bool_or(NOT weak))
       SELECT c.repository,c.count,
         CASE WHEN place<=$5 THEN (SELECT jsonb_agg(
             jsonb_strip_nulls(to_jsonb(first)-'nth'-'weak'-'key')
             ORDER BY nth,array_position($4::text[],kind))
           -- One of each kind says more than several of the first.
           FROM (SELECT *,row_number() OVER (PARTITION BY kind ORDER BY weak,files DESC,mine) AS nth
             FROM tied t WHERE t.repository=c.repository
             ORDER BY nth,array_position($4::text[],kind) LIMIT $6) first) END AS links
       FROM counted c ORDER BY place`,
      [JSON.stringify(ranges), ids, role, KINDS, most, links],
    );
    return {
      all: rows.map(({ repository }) => repository),
      count: rows.length,
      repositories: rows.slice(0, most).map(({ repository, count, links }) => ({
        repository,
        count,
        // A bigint is a text for us, and a number in JSON.
        links: (links ?? []).map((entry) => ({ ...entry, repository })),
      })),
    };
  }

  /** Who provides and who uses a name, and where the code has it. */
  references(name: string, filter: string | undefined, ids: string[]): Promise<NameReferences> {
    const only = filter?.trim().toLowerCase() ?? "";
    return this.read(async (db) => {
      let links = await this.within(db, readName(name).flatMap(rangesOf), ids);
      if (!links.length) links = await this.withPart(db, name, ids);
      const all = distinct(links.filter(uses));
      const repositories = new Set(links.map(({ repository }) => repository)).size;
      if (only) links = links.filter(having(only));

      // Only links have a version.
      const called = /[/\s]/.test(name.trim()) || isVersion(only) ? "" : codeName(name);
      const [word = ""] = called ? [...wordsOf(called)].slice(-1) : [];
      const declared = word ? await this.declared(db, called, word, only, ids) : [];
      // A plain word is in many texts, and they say little about this name.
      const mentions = partsOf(called).length > 1 ? await this.mentions(db, word, only, ids) : [];
      return {
        repositories,
        provides: byRepository(links.filter(provides)),
        uses: byRepository(links.filter(uses)),
        details: counted(all.map(({ detail }) => detail)),
        declared: { count: declared.length, places: declared.slice(0, LISTED) },
        mentioned: { count: mentions.length, repositories: mentions.slice(0, MENTIONS) },
        close: repositories || declared.length ? [] : await this.close(db, name, ids),
      };
    });
  }

  /**
   * What a part of a name finds: the last one, such as the artifact of a Maven package, or else
   * all that is below it, such as every package of a group.
   */
  private async withPart(db: pg.PoolClient, name: string, ids: string[]): Promise<Found[]> {
    const plain = name.trim().toLowerCase();
    const word = [...wordsOf(plain)].at(-1);
    if (!word || /\s|^\//.test(plain)) return [];
    const { rows } = await db.query<Found>(
      `SELECT r.slug,${LINK} FROM links l JOIN repositories r ON r.id=l.repository_id
       WHERE l.words @@ plainto_tsquery('english',$1) AND l.repository_id=ANY($2::bigint[])
         AND right(l.key,length($3))=$3 AND substr(l.key,length(l.key)-length($3),1) IN (':','/')
       LIMIT ${LOOKED_AT}`,
      [word, ids, plain],
    );
    if (rows.length) return rows;
    const ranges = ECOSYSTEMS.flatMap((ecosystem) =>
      // Each with the character that comes after it.
      [":;", "/0", "./"].map(([first, next]) => {
        const below = `${ecosystem}:${plain}`;
        return { kind: "package" as const, from: below + first, to: below + next, mine: below };
      }),
    );
    return this.within(db, ranges, ids);
  }

  private async within(db: pg.PoolClient, ranges: Range[], ids: string[]): Promise<Found[]> {
    const { rows } = await db.query<Found>(
      `SELECT r.slug,${LINK} FROM ${WITHIN} JOIN repositories r ON r.id=l.repository_id
       WHERE l.repository_id=ANY($2::bigint[]) LIMIT ${LOOKED_AT}`,
      [JSON.stringify(ranges), ids, null],
    );
    return rows;
  }

  private async declared(
    db: pg.PoolClient,
    name: string,
    word: string,
    filter: string,
    ids: string[],
  ) {
    const { rows } = await db.query<CodePlace & { repository: string; name: string }>(
      `SELECT f.repository_id AS repository,f.path,n.name,n.line
       FROM ${FILES} CROSS JOIN LATERAL unnest(f.names,f.lines) AS n(name,line)
       WHERE f.words @@ to_tsquery('english',quote_literal($1)||':A') AND lower(n.name)=lower($4)
       ORDER BY f.weight DESC,length(f.path),f.path LIMIT ${LOOKED_AT}`,
      [word, ids, filter, name],
    );
    return rows.map(({ path, line, ...rest }) => ({ ...rest, place: { path, line } }));
  }

  private async mentions(db: pg.PoolClient, word: string, filter: string, ids: string[]) {
    const { rows } = await db.query<{ repository: string; files: number; path: string }>(
      `SELECT repository_id AS repository,count(*)::int AS files,
         (array_agg(path ORDER BY weight DESC,length(path),path))[1] AS path
       FROM (SELECT f.* FROM ${FILES}
         WHERE f.words @@ plainto_tsquery('english',$1) LIMIT ${LOOKED_AT}) f
       GROUP BY repository_id ORDER BY files DESC,repository_id`,
      [word, ids, filter],
    );
    return rows;
  }

  /** Names that have the words of one that nobody has, all of them or all but the most common. */
  private async close(db: pg.PoolClient, name: string, ids: string[]): Promise<string[]> {
    const { terms } = await this.terms(db, name, ids);
    const words = terms.filter((term) => term.part);
    for (const some of [words, words.slice(0, -1)]) {
      if (!some.length) break;
      const { rows } = await db.query<{ name: string }>(
        `SELECT name FROM (
           SELECT min(name) AS name,count(*) AS found FROM links
           WHERE words @@ $1::tsquery AND repository_id=ANY($2::bigint[]) GROUP BY kind,key
           UNION ALL
           SELECT n.name,count(*) FROM files f CROSS JOIN LATERAL unnest(f.names) AS n(name)
           WHERE f.words @@ $3::tsquery AND f.repository_id=ANY($2::bigint[])
             AND lower(n.name) LIKE ALL ($4::text[]) GROUP BY n.name) names
         GROUP BY name ORDER BY max(found) DESC,length(name),name LIMIT 200`,
        [
          some.map(quoted).join(" & "),
          ids,
          some.map((term) => quoted(term) + ":A").join(" & "),
          some.map(({ lexeme }) => `%${lexeme.replace(/[\\%_]/g, "\\$&")}%`),
        ],
      );
      // "Release" has "lease" in it and is another word.
      const starts = rows.filter((row) =>
        some.every(({ lexeme }) => partsOf(row.name).some((part) => part.startsWith(lexeme))),
      );
      if (starts.length) return starts.slice(0, SAMPLES).map((row) => row.name);
    }
    return [];
  }
}

/** Keys from one to another. */
interface Range {
  kind: SharedKind;
  from: string;
  to: string;
  /** The key that it was asked for. */
  mine: string;
}

type Row = LinkRow & { key: string };
type Found = Row & { slug: string };

const provides = ({ role }: Pick<Row, "role">) => role === "provides";
const uses = ({ role }: Pick<Row, "role">) => role === "uses";
const idOf = ({ kind, key }: Pick<Row, "kind" | "key">) => kind + " " + key;

/**
 * The keys that mean the same as this one. Of two paths, one can have more in front than the
 * other: a gateway or a version. Their keys start from the end, so that one starts with the other.
 */
export function rangesOf({ kind, key }: Pick<Row, "kind" | "key">): Range[] {
  const range = (from: string, to = from) => ({ kind, from, to, mine: key });
  if (kind !== "endpoint") return [range(key)];
  return [
    ...startsOf(key).map((start) => range(start)),
    // From "limits/v1/" up to "limits/v10", which comes after everything below it.
    ...(endpointWords(key) > 1 ? [range(key + "/", key + "0")] : []),
  ];
}

/** The starts of an endpoint's key that still say something, itself included. */
function startsOf(key: string) {
  const parts = key.split("/");
  const starts = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  return starts.filter((start) => start === key || endpointWords(start) > 1);
}

/** The class or function of `com.acme.LimitService#check()` or `LimitService.java`. */
const codeName = (name: string) =>
  name
    .replace(/\([^()]*\)|\.(?:java|kts?|cs|[cm]?[jt]sx?|py|go|rb|scala|php)$/g, "")
    .split(/[^\p{L}\p{N}_$-]+/u)
    .filter(Boolean)
    .at(-1) ?? "";

const isVersion = (text: string) => /^\d/.test(text);

/** Finds a text in a link. "2" and "2." mean the versions 2.7 and 2.7.18, and not 3.2. */
function having(text: string): (link: Found) => boolean {
  if (!isVersion(text))
    return ({ name, detail, place, slug }) =>
      [name, detail, place?.path ?? "", slug].join("\n").toLowerCase().includes(text);
  const version = new RegExp(
    `(?<![\\d.]|[a-z]{2})${text.replace(/[^\w]/g, "\\$&")}${/\d$/.test(text) ? "(?!\\d)" : ""}`,
    "i",
  );
  return ({ detail }) => version.test(detail);
}

const asLink = ({
  repository,
  role,
  kind,
  name,
  detail,
  place,
  files,
}: LinkRow): RepositoryLink => ({
  repository,
  role,
  kind,
  name,
  detail,
  files,
  ...(place && { place }),
});

/** Counts repositories, and has the links of the first ones, one of each kind. */
function byRepository(links: Found[]) {
  const found = distinct(links);
  const repositories = [...new Set(found.map(({ repository }) => repository))];
  const listed = new Set(repositories.slice(0, LISTED));
  return {
    count: repositories.length,
    links: found.filter(({ repository }) => listed.has(repository)).map(asLink),
  };
}

/** For each repository and kind the link with a version, if any, that most of its files have. */
function distinct<T extends LinkRow>(links: T[]): T[] {
  const worth = ({ detail, files }: T) => (/\d/.test(detail) ? 1e6 : 0) + files;
  const best = new Map<string, T>();
  for (const entry of links) {
    const id = idOf({ kind: entry.kind, key: entry.repository });
    const known = best.get(id);
    if (!known || worth(entry) > worth(known)) best.set(id, entry);
  }
  return [...best.values()].sort((a, b) => b.files - a.files);
}

function counted(details: string[]) {
  const counts = new Map<string, number>();
  for (const detail of details) counts.set(detail, (counts.get(detail) ?? 0) + 1);
  return [...counts]
    .map(([detail, count]) => ({ detail, count }))
    .sort((a, b) => b.count - a.count || a.detail.localeCompare(b.detail))
    .slice(0, SAMPLES);
}

/** What ties repositories most surely comes first: a package is named on purpose. */
const KINDS: SharedKind[] = [
  "package",
  "project",
  "service",
  "topic",
  "endpoint",
  "image",
  "table",
];

function byKind(links: LinkRow[]) {
  return KINDS.map((kind) => links.filter((entry) => entry.kind === kind))
    .filter((found) => found.length > 0)
    .map((found) => ({
      kind: found[0]!.kind,
      count: found.length,
      links: found.slice(0, SAMPLES).map(asLink),
    }));
}

/** Not only taken from what the repository is called, which says nothing new about it. */
const isFound = ({ place }: LinkRow) => !!place;

/** Many databases have a table called "account". Alone it ties nobody. */
export const isWeak = ({ kind, name }: Pick<LinkRow, "kind" | "name">) =>
  kind === "table" && partsOf(name.slice(name.lastIndexOf(".") + 1)).length < 2;

/** Whether a word of a name is one that was asked for, in the singular or the plural. */
const alike = (part: string, wanted: ReadonlySet<string>) =>
  [part, part + "s", part.replace(/e?s$/, ""), part.replace(/s$/, "")].some((form) =>
    wanted.has(form),
  );
