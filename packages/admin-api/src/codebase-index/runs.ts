/** How up to date the index is, and the runs that keep it so. */

import type { Provider } from "@af/codebase-index";
import type pg from "pg";
import { AreaError, type Database } from "../database";
import { PAGE, type Listed } from "../http";
import type { RepositoryRef } from "./catalog";

/** A run says how far it is every ten seconds. One that has been silent for this long was killed. */
const SILENT_MINUTES = 2;
/** What the job writes when it is asked to stop. */
const STOPPED = "The run was stopped before it was done.";

/**
 * `done`: all that it could list was looked at. `partly`: something could not be listed or read.
 * `stopped`: somebody ended it. `lost`: its process ended without a word.
 */
export type RunOutcome = "running" | "done" | "partly" | "stopped" | "lost";

export interface IndexRun {
  id: string;
  startedAt: Date;
  /** Null while it runs, and when nobody knows. */
  finishedAt: Date | null;
  /** When it last said how far it was. */
  seenAt: Date;
  outcome: RunOutcome;
  /** Repositories on the code hosts, those that it read, and those that it could not read. */
  listed: number;
  read: number;
  failed: number;
  /** Repositories that are no longer there or no longer named, and are gone from the index. */
  removed: number;
  summarized: number;
  /** Repositories that still have to be read, or still had to when it last said something. */
  waiting: number;
  problem: string | null;
}

/** A repository that the run in progress holds. */
export interface WorkingOn {
  repository: RepositoryRef;
  doing: "reading" | "summary";
  since: Date | null;
}

export interface IndexState {
  /** Repositories of the last list, and those of them that were read at least once. */
  repositories: number;
  read: number;
  files: number;
  /** Changed since they were read, or never read, and not failing. */
  waiting: number;
  failing: number;
  /** What had changed on the code hosts by then is in the index. */
  asOf: Date | null;
  running: IndexRun | null;
  workingOn: WorkingOn[];
  /** The last run that ended, however it did. */
  last: IndexRun | null;
}

const RUN = `id,started_at AS "startedAt",finished_at AS "finishedAt",seen_at AS "seenAt",
  CASE WHEN finished_at IS NULL AND seen_at>now()-interval '${SILENT_MINUTES} minutes' THEN 'running'
    WHEN finished_at IS NULL THEN 'lost' WHEN problem='${STOPPED}' THEN 'stopped'
    WHEN problem IS NOT NULL OR failed>0 THEN 'partly' ELSE 'done' END AS outcome,
  listed,read,failed,removed,summarized,waiting,problem`;

export async function runningRun(db: pg.PoolClient): Promise<IndexRun | null> {
  const { rows } = await db.query<IndexRun>(
    `SELECT ${RUN} FROM runs WHERE finished_at IS NULL
       AND seen_at>now()-interval '${SILENT_MINUTES} minutes' ORDER BY started_at DESC LIMIT 1`,
  );
  return rows[0] ?? null;
}

/** The last run that began, by the clock of the database. `0`: there was none yet. */
export async function newestRun(database: Database): Promise<{ id: string; now: Date }> {
  try {
    return await database.read("index", async (db) => {
      const { rows } = await db.query<{ id: string; now: Date }>(
        `SELECT coalesce(max(id),0)::text AS id,now() AS now FROM runs`,
      );
      return rows[0]!;
    });
  } catch (error) {
    // The first run makes the tables, and there is nothing in them to go by.
    if (error instanceof AreaError && error.problem === "missing")
      return { id: "0", now: new Date() };
    throw error;
  }
}

/** Null: no run has made the index yet. Some runs are over although their rows do not say so. */
export async function indexState(
  database: Database,
  isOver: (run: string) => boolean = () => false,
): Promise<IndexState | null> {
  try {
    return await database.read("index", async (db) => {
      const { rows } = await db.query<
        Pick<IndexState, "repositories" | "read" | "files" | "waiting" | "failing" | "asOf">
      >(
        `SELECT count(*)::int AS repositories,count(read_at)::int AS read,
           coalesce(sum((facts->>'files')::int),0)::int AS files,
           (count(*) FILTER (WHERE failure IS NOT NULL))::int AS failing,
           (count(*) FILTER (WHERE failure IS NULL AND head IS NOT NULL
             AND (read_head IS DISTINCT FROM head
               OR version<(SELECT max(version) FROM repositories))))::int AS waiting,
           -- Runs are kept for half a year. What they listed says it as well.
           coalesce((SELECT max(started_at) FROM runs WHERE finished_at IS NOT NULL
             AND problem IS NULL),max(listed_at) FILTER (WHERE read_at IS NOT NULL)) AS "asOf"
         FROM repositories`,
      );
      const { rows: ended } = await db.query<IndexRun>(
        `SELECT * FROM (SELECT ${RUN} FROM runs) r WHERE outcome<>'running'
         ORDER BY "startedAt" DESC LIMIT 1`,
      );
      const seen = await runningRun(db);
      const running = seen && !isOver(seen.id) ? seen : null;
      return {
        ...rows[0]!,
        running: running && { ...(await soFar(db, running)), waiting: rows[0]!.waiting },
        workingOn: running ? await held(db) : [],
        last: ended[0] ?? null,
      };
    });
  } catch (error) {
    if (error instanceof AreaError && error.problem === "missing") return null;
    throw error;
  }
}

/** A repository that the index has read, and with which version of the analysis. */
export interface Indexed {
  provider: Provider;
  slug: string;
  version: number;
}

/** Every repository that was read. Before the first run there are none. */
export async function indexed(database: Database): Promise<Indexed[]> {
  try {
    return await database.read("index", async (db) => {
      const { rows } = await db.query<Indexed>(
        `SELECT provider,slug,version FROM repositories WHERE read_at IS NOT NULL ORDER BY slug,id`,
      );
      return rows;
    });
  } catch (error) {
    if (error instanceof AreaError && error.problem === "missing") return [];
    throw error;
  }
}

/** A run writes its numbers down every ten seconds. What it did to the repositories shows at once. */
async function soFar(db: pg.PoolClient, run: IndexRun): Promise<IndexRun> {
  const { rows } = await db.query<Pick<IndexRun, "listed" | "read" | "failed">>(
    `SELECT (count(*) FILTER (WHERE listed_at>=$1))::int AS listed,
       (count(*) FILTER (WHERE read_at>=$1))::int AS read,
       (count(*) FILTER (WHERE failure IS NOT NULL AND attempted_at>=$1))::int AS failed
     FROM repositories`,
    [run.startedAt],
  );
  const { listed, read, failed } = rows[0]!;
  // A repository whose commit was read before counts as read, and only the run knows of it.
  return { ...run, listed, read: Math.max(read, run.read), failed };
}

/** The repositories that a run holds. Reading one counts as a try, and summing it up does not. */
async function held(db: pg.PoolClient): Promise<WorkingOn[]> {
  const { rows } = await db.query<RepositoryRef & { reading: boolean; since: Date | null }>(
    `SELECT id,provider,slug,sha,attempts>0 AND (read_at IS NULL OR attempted_at>read_at) AS reading,
       attempted_at AS since
     FROM repositories WHERE claim IS NOT NULL AND lease_until>now()
     ORDER BY reading DESC,attempted_at,slug`,
  );
  return rows.map(({ reading, since, ...repository }) => ({
    repository,
    doing: reading ? "reading" : "summary",
    since: reading ? since : null,
  }));
}

export function listRuns(database: Database, skip: number): Promise<Listed<IndexRun>> {
  return database.read("index", async (db) => {
    const { rows } = await db.query<IndexRun & { total: number }>(
      `SELECT ${RUN},count(*) OVER ()::int AS total FROM runs
       ORDER BY started_at DESC,id DESC LIMIT ${PAGE} OFFSET $1`,
      [skip],
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...run }) => run) };
  });
}
