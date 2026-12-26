import { pluginActionSchema, type PluginAction, type RequestReply } from "@af/core";
import type pg from "pg";

/** Changes to another system that an agent drafted, and whose connection they need. */
export interface Proposals {
  plugin: PluginAction["plugin"];
  connectionId: string;
  site: string;
  writes: PluginAction["write"][];
  /** The draft that has to be pushed before these can be sent. */
  awaits?: string;
}

type DB = Pick<pg.Pool, "query">;

/** Publishing the turn's work leaves its proposals as they are. Any later turn ends them. */
const CURRENT = `t.state->>'turn'=a.turn::text AND (t.status='completed' OR t.publication_id IS NOT NULL)`;

export async function saveProposals(
  db: pg.PoolClient,
  taskId: string,
  turn: number,
  proposals: Proposals,
) {
  const { rows } = await db.query<{ id: string }>(
    `
    INSERT INTO plugin_actions(task_id,turn,plugin,connection_id,site,proposal,awaits)
    SELECT $1,$2,$6,$3,$4,value,$7 FROM jsonb_array_elements($5::jsonb)
    RETURNING id`,
    [
      taskId,
      turn,
      proposals.connectionId,
      proposals.site,
      JSON.stringify(proposals.writes),
      proposals.plugin,
      proposals.awaits ?? null,
    ],
  );
  return rows.map((row) => row.id);
}

/** A new reply to a comment takes the place of one that an earlier turn left waiting. */
export async function replaceReplies(db: DB, taskId: string, turn: number, writes: RequestReply[]) {
  await db.query(
    `UPDATE plugin_actions a SET awaits=NULL FROM jsonb_array_elements($3::jsonb) w
     WHERE a.task_id=$1 AND a.turn<$2 AND a.status='pending' AND a.awaits IS NOT NULL
       AND a.proposal->'thread'=w->'thread' AND a.proposal#>'{to,url}'=w#>'{to,url}'`,
    [taskId, turn, JSON.stringify(writes)],
  );
}

/** The change is on the request, so what tells of it can be sent, as if this turn drafted it. */
export async function releaseReplies(db: DB, taskId: string, draft: string, turn: number) {
  const { rows } = await db.query<{ id: string }>(
    `UPDATE plugin_actions SET awaits=NULL,turn=$3
     WHERE task_id=$1 AND awaits=$2 AND status='pending' RETURNING id`,
    [taskId, draft, turn],
  );
  return rows.map(({ id }) => id);
}

export class PluginActions {
  constructor(private readonly pool: pg.Pool) {}

  async list(taskId: string) {
    const { rows } = await this.pool.query(
      `
      SELECT a.id,a.plugin,a.site,a.proposal AS write,a.result,
        CASE WHEN a.status='pending' AND a.awaits=(
            SELECT d.id FROM private_drafts d WHERE d.task_id=a.task_id
              AND d.repo_id::text=a.proposal->>'repoId' AND d.completed_at IS NOT NULL
            ORDER BY d.seq DESC LIMIT 1) THEN 'waiting'
          WHEN a.status='pending' AND NOT (a.awaits IS NULL AND ${CURRENT}) THEN 'expired'
          WHEN a.status='sending' AND claimed_at<now()-interval '2 minutes' THEN 'uncertain'
          ELSE a.status END AS status
      FROM plugin_actions a JOIN tasks t ON t.id=a.task_id WHERE a.task_id=$1`,
      [taskId],
    );
    return rows.map((row) => pluginActionSchema.parse(row));
  }

  /** Commit the claim before sending anything. Never replay an interrupted external write. */
  async claim(taskId: string, id: string, connectionId: string | null) {
    const { rows } = await this.pool.query(
      `
      UPDATE plugin_actions a SET status=CASE WHEN $3::text IS NULL THEN 'dismissed' ELSE 'sending' END,
        claimed_at=now()
      FROM tasks t WHERE a.id=$2 AND a.task_id=$1 AND a.status='pending' AND a.awaits IS NULL
        AND t.id=a.task_id AND ${CURRENT}
        AND ($3::text IS NULL OR a.connection_id=$3)
      RETURNING a.id,a.plugin,a.site,a.proposal AS write,a.status,a.result`,
      [taskId, id, connectionId],
    );
    return rows.length ? pluginActionSchema.parse(rows[0]) : null;
  }

  async finish(
    id: string,
    outcome: NonNullable<PluginAction["result"]> | "rejected" | "uncertain",
  ) {
    const result = typeof outcome === "string" ? null : outcome;
    const { rows } = await this.pool.query(
      `
      UPDATE plugin_actions SET status=$2,result=$3 WHERE id=$1 AND status='sending'
      RETURNING id,plugin,site,proposal AS write,status,result`,
      [id, result ? "completed" : outcome, result],
    );
    return pluginActionSchema.parse(rows[0]);
  }
}
