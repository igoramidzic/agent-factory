import { pluginActionSchema, type PluginAction } from "@af/core";
import type pg from "pg";

/** Changes to another system that an agent drafted, and whose connection they need. */
export interface Proposals {
  plugin: PluginAction["plugin"];
  connectionId: string;
  site: string;
  writes: PluginAction["write"][];
}

export async function saveProposals(
  db: pg.PoolClient,
  taskId: string,
  turn: number,
  proposals: Proposals,
) {
  const { rows } = await db.query<{ id: string }>(
    `
    INSERT INTO plugin_actions(task_id,turn,plugin,connection_id,site,proposal)
    SELECT $1,$2,$6,$3,$4,value FROM jsonb_array_elements($5::jsonb)
    RETURNING id`,
    [
      taskId,
      turn,
      proposals.connectionId,
      proposals.site,
      JSON.stringify(proposals.writes),
      proposals.plugin,
    ],
  );
  return rows.map((row) => row.id);
}

export class PluginActions {
  constructor(private readonly pool: pg.Pool) {}

  async list(taskId: string) {
    const { rows } = await this.pool.query(
      `
      SELECT a.id,a.plugin,a.site,a.proposal AS write,a.result,
        CASE WHEN a.status='pending' AND (t.status<>'completed' OR t.state->>'turn'<>a.turn::text)
          THEN 'expired'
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
      FROM tasks t WHERE a.id=$2 AND a.task_id=$1 AND a.status='pending'
        AND t.id=a.task_id AND t.status='completed' AND t.state->>'turn'=a.turn::text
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
