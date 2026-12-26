import { pluginActionSchema, type PluginAction, type RequestReply } from "@af/core";
import type pg from "pg";

/** Changes to another system that an agent proposed, and whose connection they need. */
export interface Proposals {
  plugin: PluginAction["plugin"];
  connectionId: string;
  site: string;
  writes: PluginAction["write"][];
  /** The draft that has to be pushed before these can be sent. */
  awaits?: string;
}
/** The turn that carries a proposal out, as its worker holds it. */
export interface ActingTurn {
  taskId: string;
  worker: string;
  turn: number;
  /** The last message the turn has read. */
  through: number;
}
export type OpenAction = PluginAction & {
  /** The turn whose answer showed it. */
  turn: number;
  /** This turn, or the one before it, sent it. */
  acted: boolean;
};

type DB = Pick<pg.Pool, "query">;

/** Proposals on one comment, or in Jira, take the place of what is still open there. */
export async function saveProposals(
  db: DB,
  taskId: string,
  turn: number,
  proposals: Proposals,
): Promise<void> {
  const writes = JSON.stringify(proposals.writes);
  await db.query(
    `UPDATE plugin_actions a SET status='dismissed' WHERE a.task_id=$1 AND a.turn<$2
       AND a.status='pending' AND a.plugin=$3 AND ($3='jira' OR EXISTS (
         SELECT 1 FROM jsonb_array_elements($4::jsonb) w
         WHERE a.proposal->'thread'=w->'thread' AND a.proposal#>'{to,url}'=w#>'{to,url}'))`,
    [taskId, turn, proposals.plugin, writes],
  );
  await db.query(
    `INSERT INTO plugin_actions(task_id,turn,plugin,connection_id,site,proposal,awaits)
     SELECT $1,$2,$3,$5,$6,value,$7 FROM jsonb_array_elements($4::jsonb)`,
    [
      taskId,
      turn,
      proposals.plugin,
      writes,
      proposals.connectionId,
      proposals.site,
      proposals.awaits ?? null,
    ],
  );
}

/**
 * The change is on the request, so what tells of it can be sent, as if this turn proposed it.
 * `open`: every reply that can be sent now and that this turn showed.
 */
export async function releaseReplies(db: DB, taskId: string, draft: string, turn: number) {
  const { rows: released } = await db.query<{ proposal: RequestReply }>(
    `UPDATE plugin_actions SET awaits=NULL,turn=$3
     WHERE task_id=$1 AND awaits=$2 AND status='pending' RETURNING proposal`,
    [taskId, draft, turn],
  );
  if (!released.length) return;
  const { rows: open } = await db.query<{ proposal: RequestReply }>(
    `SELECT proposal FROM plugin_actions
     WHERE task_id=$1 AND turn=$2 AND status='pending' AND awaits IS NULL AND plugin<>'jira'`,
    [taskId, turn],
  );
  return {
    released: released.map(({ proposal }) => proposal),
    open: open.map(({ proposal }) => proposal),
  };
}

/** Waits for the draft that the chat has now. One that awaits an older draft can never be sent. */
const WAITS = `a.awaits=(SELECT d.id FROM private_drafts d WHERE d.task_id=a.task_id
  AND d.repo_id::text=a.proposal->>'repoId' AND d.completed_at IS NOT NULL
  ORDER BY d.seq DESC LIMIT 1)`;
const STATUS = `CASE WHEN a.status='pending' AND a.awaits IS NOT NULL
    THEN CASE WHEN ${WAITS} THEN 'waiting' ELSE 'expired' END
  WHEN a.status='sending' AND a.claimed_at<now()-interval '2 minutes' THEN 'uncertain'
  ELSE a.status END`;

export class PluginActions {
  constructor(private readonly pool: DB) {}

  /** All of a chat's, to read those that its older answers refer to by ID. */
  async list(taskId: string): Promise<PluginAction[]> {
    const { rows } = await this.pool.query(
      `SELECT a.id,a.plugin,a.site,a.proposal AS write,a.result,${STATUS} AS status
       FROM plugin_actions a WHERE a.task_id=$1`,
      [taskId],
    );
    return rows.map((row) => pluginActionSchema.parse(row));
  }

  /** What a turn can carry out, what still waits, and what was just carried out. Oldest first. */
  async open(taskId: string, turn: number): Promise<OpenAction[]> {
    const { rows } = await this.pool.query<{ turn: number; acted: boolean }>(
      `SELECT a.id,a.plugin,a.site,a.proposal AS write,a.result,${STATUS} AS status,a.turn,
         a.acted_turn IS NOT NULL AS acted
       FROM plugin_actions a WHERE a.task_id=$1 AND (a.acted_turn>=$2-1
         OR (a.status='pending' AND a.turn<$2 AND (a.awaits IS NULL OR ${WAITS})))
       ORDER BY a.turn,a.id`,
      [taskId, turn],
    );
    return rows.map((row) => ({
      ...pluginActionSchema.parse(row),
      turn: row.turn,
      acted: row.acted,
    }));
  }

  /** Commit the claim before sending anything. Never replay an interrupted external write. */
  async claim(
    { taskId, turn }: Pick<ActingTurn, "taskId" | "turn">,
    id: string,
    connectionId: string,
  ): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE plugin_actions SET status='sending',claimed_at=now(),acted_turn=$3
       WHERE id=$2 AND task_id=$1 AND status='pending' AND awaits IS NULL AND turn<$3
         AND connection_id=$4`,
      [taskId, id, turn, connectionId],
    );
    return !!rowCount;
  }

  async finish(
    id: string,
    outcome: NonNullable<PluginAction["result"]> | "rejected" | "uncertain",
  ): Promise<void> {
    const result = typeof outcome === "string" ? null : outcome;
    await this.pool.query(
      "UPDATE plugin_actions SET status=$2,result=$3 WHERE id=$1 AND status='sending'",
      [id, result ? "completed" : outcome, result],
    );
  }
}
