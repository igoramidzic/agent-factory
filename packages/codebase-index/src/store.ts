/**
 * The side that writes the index. Only the job fills it. The service that owns the database makes
 * the schema for the job with `prepareSchema`.
 */

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { type SharedKind } from "@af/core";
import { GRANT_LOCK_KEY, transaction, type Db } from "@af/db/connection";
import pg from "pg";
import { wordsOf } from "./names";

export const migrations = fileURLToPath(new URL("../migrations", import.meta.url));

/** Counts up when the analysis finds more or other things, so that every repository is read again. */
export const ANALYSIS_VERSION = 4;

/**
 * Makes the schema for a job that signs in as `user` and may not make one itself. The service that
 * owns the database calls it. The user can then make tables there, and nowhere else.
 */
export async function prepareSchema(pool: pg.Pool, schema: string, user: string): Promise<void> {
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [GRANT_LOCK_KEY]);
    // Also true of a schema that the job has made itself, where there is nothing to grant.
    const { rows } = await db.query<{ done: boolean }>(
      `SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = $1
         AND has_schema_privilege($2::name, oid, 'USAGE')
         AND has_schema_privilege($2::name, oid, 'CREATE')) AS done`,
      [schema, user],
    );
    if (rows[0]!.done) return;
    const name = pg.escapeIdentifier(schema);
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${name}`);
    await db.query(`GRANT USAGE, CREATE ON SCHEMA ${name} TO ${pg.escapeIdentifier(user)}`);
  });
}

/** A repository that is being read for this long without a sign of life was given up. */
const LEASE_SECONDS = 300;
/** What cannot be read is tried again in another night, so that it does not hold up the rest. */
const ATTEMPTS = 3;
const ATTEMPTS_HOURS = 12;
/** Rows per statement. */
const BATCH = 500;
/** What fits in one vector of PostgreSQL: a megabyte of words, with some bytes to manage each. */
const VECTOR = { bytes: 1_000_000, word: 5 };
/** Names of each kind that a summary goes by. */
const MATERIAL_NAMES = 15;
const RUNS_DAYS = 180;

export type Provider = "github" | "gitlab";

/** A repository as its host lists it. */
export interface ListedRepository {
  provider: Provider;
  hostId: string;
  slug: string;
  description: string;
  topics: string[];
  /** Null when it is empty. */
  branch: string | null;
  head: string | null;
}

/** A repository that this process is about to read. */
export interface ClaimedRepository {
  id: string;
  claim: string;
  provider: Provider;
  hostId: string;
  slug: string;
  head: string;
  /** The commit and the analysis that its rows are from. */
  sha: string | null;
  version: number | null;
}

export interface IndexedFile {
  path: string;
  /** The types and functions that it declares, and the line of each. */
  names: string[];
  lines: number[];
  /** How much it counts that something is found in it. */
  weight: number;
  /** The words of its text. */
  words: string[];
}

/** One name that a repository provides or uses. */
export interface IndexedLink {
  role: "provides" | "uses";
  kind: SharedKind;
  key: string;
  name: string;
  /** What is said about it there, such as the version of a package. */
  detail: string;
  /** The first files that say so. */
  places: { path: string; line: number }[];
  /** How many files say so. */
  files: number;
}

/** What the analysis of a repository found. */
export interface RepositoryContent {
  files: IndexedFile[];
  links: IndexedLink[];
  facts: { readme: string } & object;
}

/** A repository that this process is about to sum up, and what the index has on it. */
export interface RepositoryMaterial {
  id: string;
  claim: string;
  slug: string;
  description: string;
  topics: string[];
  facts: Record<string, unknown>;
  /** What the summary that it has went by. */
  summaryKey: string | null;
  /** Names that it provides and uses, those of most files first. */
  names: { role: "provides" | "uses"; kind: SharedKind; name: string }[];
  /** The types and functions of its main files. */
  declares: string[];
}

/** The problem of a run that was told to end. */
export const STOPPED = "The run was stopped before it was done.";

/** What a run did, for its row and for the log. */
export interface RunCounts {
  listed: number;
  read: number;
  failed: number;
  removed: number;
  summarized: number;
  problem: string | null;
}

const text = (words: Iterable<string>) => [...words].join(" ");
/** PostgreSQL takes no zeros in a text, and no half of an emoji, as one has that was cut there. */
const json = (value: unknown) =>
  JSON.stringify(value, (_, part: unknown) =>
    typeof part === "string" ? part.replace(/[\0\p{Cs}]/gu, "") : part,
  );
/** The stems of words, as the searches look for them. Without a weight they need no positions. */
const vector = (column: string, weight?: "A" | "B" | "C" | "D") =>
  weight
    ? `setweight(to_tsvector('english',${column}),'${weight}')`
    : `strip(to_tsvector('english',${column}))`;

/** Waits to be read: it is new, it changed, or an older analysis read it. */
const DUE = `head IS NOT NULL AND (read_head IS DISTINCT FROM head OR version IS DISTINCT FROM $1)`;
const TRIES = `CASE WHEN attempted_at<now()-make_interval(hours => ${ATTEMPTS_HOURS}) THEN 0 ELSE attempts END`;

export class IndexStore {
  constructor(private readonly pool: pg.Pool) {}

  /** Starts a run and says when that was. What is not listed from then on is gone. */
  async startRun(): Promise<{ id: string; at: Date }> {
    await this.pool.query(`DELETE FROM runs WHERE started_at<now()-make_interval(days => $1)`, [
      RUNS_DAYS,
    ]);
    const { rows } = await this.pool.query<{ id: string; at: Date }>(
      `INSERT INTO runs DEFAULT VALUES RETURNING id,started_at AS at`,
    );
    return rows[0]!;
  }

  /** Writes down how far a run is, or how it ended. Says how many still wait to be read. */
  async saveRun(
    id: string,
    version: number,
    counts: RunCounts,
    { finished }: { finished: boolean },
  ): Promise<number> {
    const { listed, read, failed, removed, summarized, problem } = counts;
    const { rows } = await this.pool.query<{ waiting: number }>(
      `UPDATE runs SET seen_at=now(),finished_at=CASE WHEN $3 THEN now() END,listed=$4,read=$5,
         failed=$6,removed=$7,summarized=$8,problem=$9,
         waiting=(SELECT count(*) FROM repositories WHERE ${DUE})
       WHERE id=$2 AND finished_at IS NULL RETURNING waiting`,
      [version, id, finished, listed, read, failed, removed, summarized, problem],
    );
    // One that is on its way when the run ends comes too late to change it.
    return rows[0]?.waiting ?? 0;
  }

  /** Takes over what a host lists. A repository that was renamed or moved keeps its rows. */
  async saveListed(repositories: ListedRepository[]): Promise<void> {
    const rows = repositories.map((repository) => ({
      ...repository,
      name: text(wordsOf(repository.slug)),
      known: text(wordsOf([repository.description, ...repository.topics].join(" "))),
    }));
    await this.pool.query(
      `INSERT INTO repositories AS r
         (provider,host_id,slug,description,topics,branch,head,listed_at,about)
       SELECT provider,"hostId",slug,description,topics,branch,head,now(),
         ${vector("name", "A")}||${vector("known", "B")}
       FROM jsonb_to_recordset($1::jsonb) AS t(provider text,"hostId" text,slug text,
         description text,topics text[],branch text,head text,name text,known text)
       ON CONFLICT (provider,host_id) DO UPDATE SET slug=excluded.slug,
         description=excluded.description,topics=excluded.topics,branch=excluded.branch,
         head=excluded.head,listed_at=excluded.listed_at,
         about=excluded.about||ts_filter(r.about,'{c,d}')`,
      [json(rows)],
    );
  }

  /** Forgets the repositories of a host that it has not listed since. */
  async removeUnlisted(provider: Provider, since: Date): Promise<number> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM repositories WHERE provider=$1 AND listed_at<$2`,
      [provider, since],
    );
    return rowCount ?? 0;
  }

  /**
   * Forgets what was read before this moment, so that every repository is read and summed up again.
   * What the hosts list stays. Doing it twice for the same moment does no harm: what was read since
   * then stays too. Says how many repositories it was.
   */
  forgetReadBefore(moment: Date): Promise<number> {
    return transaction(this.pool, async (db) => {
      // Others may read, and nobody may write what this is about to empty.
      await db.query("LOCK TABLE repositories IN SHARE ROW EXCLUSIVE MODE");
      // A run that holds one of these finds that it has lost it, and writes nothing.
      const { rows } = await db.query<{ id: string }>(
        `UPDATE repositories SET read_head=NULL,sha=NULL,version=NULL,read_at=NULL,claim=NULL,
           lease_until=NULL,attempts=0,attempted_at=NULL,failure=NULL,facts='{}',summary='',
           summary_key=NULL,summary_of=NULL,about=ts_filter(about,'{a,b}'),words=''
         WHERE coalesce(read_at,attempted_at)<$1 RETURNING id`,
        [moment],
      );
      const { rows: left } = await db.query(
        "SELECT FROM repositories WHERE read_at IS NOT NULL LIMIT 1",
      );
      // Emptying a table takes a moment and gives its space back. Deleting millions of rows does not.
      if (!left.length) await db.query("TRUNCATE files,links");
      else
        for (const table of ["files", "links"])
          await db.query(`DELETE FROM ${table} WHERE repository_id=ANY($1::bigint[])`, [
            rows.map(({ id }) => id),
          ]);
      return rows.length;
    });
  }

  /**
   * The next repository to read, held for the caller. Those that were tried least go first: one
   * that ends the process must not keep the others from being read in the next. Those that could
   * not be read in another night come after all that could be new, since most fail again.
   */
  async claim(version: number): Promise<ClaimedRepository | null> {
    const { rows } = await this.pool.query<ClaimedRepository>(
      `UPDATE repositories SET claim=$2,lease_until=now()+make_interval(secs => $3),
         attempts=${TRIES}+1,attempted_at=now()
       WHERE id=(SELECT id FROM repositories WHERE ${DUE} AND ${TRIES}<$4
           AND (lease_until IS NULL OR lease_until<now())
         ORDER BY ${TRIES},failure IS NOT NULL,read_at NULLS FIRST,id
         LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id,claim,provider,host_id AS "hostId",slug,head,sha,version`,
      [version, randomUUID(), LEASE_SECONDS, ATTEMPTS],
    );
    return rows[0] ?? null;
  }

  /** Keeps a repository for longer. False: another run has taken it over. */
  async renew({ id, claim }: ClaimedRepository): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE repositories SET lease_until=now()+make_interval(secs => $3)
       WHERE id=$1 AND claim=$2`,
      [id, claim, LEASE_SECONDS],
    );
    return rowCount === 1;
  }

  /** Puts what was read in the place of what was there. False: another run has taken it over. */
  save(
    repository: ClaimedRepository,
    { sha, version }: { sha: string; version: number },
    { files, links, facts }: RepositoryContent,
  ): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const readme = text(wordsOf(facts.readme));
      const { rowCount } = await db.query(
        `UPDATE repositories SET read_head=$3,sha=$4,version=$5,read_at=now(),facts=$6,
           about=ts_filter(about,'{a,b,c}')||${vector("$7", "D")},words=${vector("$8")},
           claim=NULL,lease_until=NULL,attempts=0,failure=NULL
         WHERE id=$1 AND claim=$2`,
        [
          repository.id,
          repository.claim,
          repository.head,
          sha,
          version,
          json(facts),
          readme,
          text(allWords(files)),
        ],
      );
      if (!rowCount) return false;
      await db.query(`DELETE FROM files WHERE repository_id=$1`, [repository.id]);
      await db.query(`DELETE FROM links WHERE repository_id=$1`, [repository.id]);
      await insertFiles(db, repository.id, files);
      await insertLinks(db, repository.id, links);
      return true;
    });
  }

  /** The commit is another one, but it was already read, as after a merge that was taken back. */
  async keep(repository: ClaimedRepository): Promise<void> {
    await this.pool.query(
      `UPDATE repositories SET read_head=$3,claim=NULL,lease_until=NULL,attempts=0,failure=NULL
       WHERE id=$1 AND claim=$2`,
      [repository.id, repository.claim, repository.head],
    );
  }

  /** Hands back what the caller will not finish, as if it had never been claimed. */
  async release({ id, claim }: Pick<ClaimedRepository, "id" | "claim">): Promise<void> {
    await this.pool.query(
      `UPDATE repositories SET claim=NULL,lease_until=NULL,attempts=greatest(attempts-1,0)
       WHERE id=$1 AND claim=$2`,
      [id, claim],
    );
  }

  /** What was read before stays. */
  async fail({ id, claim }: ClaimedRepository, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE repositories SET claim=NULL,lease_until=NULL,failure=$3 WHERE id=$1 AND claim=$2`,
      [id, claim, reason.slice(0, 500)],
    );
  }

  /**
   * The next repository that was read since it was last summed up, held for the caller. One that
   * could not be summed up stays held for a while, so that the others are next.
   */
  async claimSummary(): Promise<RepositoryMaterial | null> {
    const { rows } = await this.pool.query<Omit<RepositoryMaterial, "names" | "declares">>(
      `UPDATE repositories SET claim=$1,lease_until=now()+make_interval(secs => $2)
       WHERE id=(SELECT id FROM repositories WHERE read_at IS NOT NULL
           AND summary_of IS DISTINCT FROM read_at AND (lease_until IS NULL OR lease_until<now())
         ORDER BY summary_of NULLS FIRST,id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id,claim,slug,description,topics,facts,summary_key AS "summaryKey"`,
      [randomUUID(), LEASE_SECONDS],
    );
    const [row] = rows;
    if (!row) return null;
    const { rows: names } = await this.pool.query<RepositoryMaterial["names"][number]>(
      `SELECT role,kind,name FROM (SELECT role,kind,name,files,
           row_number() OVER (PARTITION BY role,kind ORDER BY files DESC,key) AS nth
         FROM links WHERE repository_id=$1) l WHERE nth<=$2 ORDER BY role,kind,nth`,
      [row.id, MATERIAL_NAMES],
    );
    const { rows: declares } = await this.pool.query<{ name: string }>(
      `SELECT names[1] AS name FROM files WHERE repository_id=$1 AND names<>'{}'
       ORDER BY weight DESC,cardinality(names) DESC,path LIMIT $2`,
      [row.id, MATERIAL_NAMES * 2],
    );
    return { ...row, names, declares: declares.map(({ name }) => name) };
  }

  /** Without a summary, the one that it has still holds. */
  async saveSummary(
    { id, claim }: Pick<RepositoryMaterial, "id" | "claim">,
    summary?: { text: string; key: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE repositories SET summary_of=read_at,claim=NULL,lease_until=NULL${
        summary
          ? `,summary=$3,summary_key=$4,about=ts_filter(about,'{a,b,d}')||${vector("$5", "C")}`
          : ""
      } WHERE id=$1 AND claim=$2`,
      [id, claim, ...(summary ? [summary.text, summary.key, text(wordsOf(summary.text))] : [])],
    );
  }

  /** Lets the planner know what the tables hold now, and makes room of what was replaced. */
  async tidy(): Promise<void> {
    await this.pool.query(`VACUUM (ANALYZE) repositories,files,links`);
  }
}

/** The words of all files, up to what fits. The largest repositories have more in their files. */
function* allWords(files: IndexedFile[]) {
  const all = new Set<string>();
  for (const { path, names, words } of files) {
    for (const word of words) all.add(word);
    wordsOf([path, ...names].join(" "), all);
  }
  let room = VECTOR.bytes;
  for (const word of all) {
    room -= Buffer.byteLength(word) + VECTOR.word;
    if (room < 0) return;
    yield word;
  }
}

async function insertFiles(db: Db, id: string, files: IndexedFile[]) {
  for (let at = 0; at < files.length; at += BATCH) {
    const rows = files.slice(at, at + BATCH).map(({ path, names, lines, weight, words }) => {
      const folder = path.lastIndexOf("/") + 1;
      const called = wordsOf(path.slice(folder).replace(/\.\w+$/, ""));
      for (const name of names) wordsOf(name, called);
      return {
        path,
        names,
        lines,
        weight,
        called: text(called),
        folders: text(wordsOf(path.slice(0, folder))),
        words: text(words),
      };
    });
    await db.query(
      `INSERT INTO files (repository_id,path,names,lines,weight,words)
       SELECT $1,path,names,lines,weight,
         ${vector("called", "A")}||${vector("folders", "B")}||${vector("words")}
       FROM jsonb_to_recordset($2::jsonb) AS t(path text,names text[],lines integer[],weight real,
         called text,folders text,words text)`,
      [id, json(rows)],
    );
  }
}

async function insertLinks(db: Db, id: string, links: IndexedLink[]) {
  for (let at = 0; at < links.length; at += BATCH)
    await db.query(
      `INSERT INTO links (repository_id,role,kind,key,name,detail,places,files,words)
       SELECT $1,role,kind,key,name,detail,places,files,${vector("words")}
       FROM jsonb_to_recordset($2::jsonb) AS t(role text,kind text,key text,name text,detail text,
         places jsonb,files integer,words text)`,
      [
        id,
        json(
          links.slice(at, at + BATCH).map((link) => ({ ...link, words: text(wordsOf(link.name)) })),
        ),
      ],
    );
}
