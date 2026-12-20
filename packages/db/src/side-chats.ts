import { StoreError, type SideChatHistory, type SideQuestion, type SideTurn } from "@af/core";
import type pg from "pg";

export class SideChats {
  constructor(private readonly pool: pg.Pool) {}

  async history(taskId: string, chatId?: string): Promise<SideChatHistory> {
    const { rows: chats } = await this.pool.query<{ id: string; title: string }>(
      `SELECT chat_id AS id, left(max(question) FILTER (WHERE position=1), 100) AS title
       FROM side_chat_turns WHERE task_id=$1 GROUP BY chat_id ORDER BY max(created_at) DESC`,
      [taskId],
    );
    const selected = chatId ?? chats[0]?.id;
    return { chats, turns: selected ? await this.turns(taskId, selected) : [] };
  }

  async turns(taskId: string, chatId: string) {
    const { rows } = await this.pool.query<SideTurn>(
      `SELECT id, question, kind, text, sent, model, effort FROM side_chat_turns
       WHERE task_id=$1 AND chat_id=$2 ORDER BY position`,
      [taskId, chatId],
    );
    return rows;
  }

  /** Only public dialogue and progress. Never load raw model transcripts,
   * tool results, review evidence, attachment bodies or runner logs. */
  async activity(taskId: string) {
    const { rows } = await this.pool.query<{ line: string }>(
      `WITH recent AS (
         SELECT seq, concat(type, ' ', left(CASE type
           WHEN 'user.message' THEN payload->>'text'
           WHEN 'agent.message' THEN payload->>'text'
           WHEN 'task.completed' THEN payload->>'summary'
           WHEN 'task.failed' THEN payload->>'error'
           WHEN 'task.cancelled' THEN payload->>'reason'
           WHEN 'input.requested' THEN payload->>'question'
           WHEN 'input.answered' THEN payload->'answer'->>'text'
           WHEN 'step.started' THEN payload->>'step'
           WHEN 'agent.tool' THEN concat_ws(' ',payload->>'tool',payload->>'summary')
           WHEN 'repo.resolved' THEN concat_ws(' ',payload->>'repo',payload->>'revision')
           WHEN 'draft' THEN concat_ws(' ',payload->>'phase',payload->>'files')
           WHEN 'publication' THEN payload->>'phase'
           WHEN 'execution' THEN concat_ws(' ',payload->>'phase',payload#>>'{result,exitCode}')
         END,16000)) AS line
         FROM task_events WHERE task_id=$1 AND type IN
           ('user.message','task.completed','task.failed','task.cancelled','step.started','repo.resolved',
            'input.requested','input.answered','agent.message','agent.tool','execution','draft','publication')
           AND NOT (type='agent.message' AND payload ? 'messageId')
           AND NOT (type='execution' AND payload->>'phase'='output')
         ORDER BY seq DESC LIMIT 80
       ), streaming AS (
         -- Completed replies are already in task.completed. Keep the live
         -- answer together so its individual tokens don't evict earlier turns.
         SELECT seq, payload->>'text' AS chunk FROM task_events
         WHERE task_id=$1 AND type='agent.message' AND payload ? 'messageId'
           AND seq > coalesce((SELECT max(seq) FROM task_events WHERE task_id=$1
             AND type IN ('task.completed','task.failed','task.cancelled')),0)
         ORDER BY seq DESC LIMIT 2048
       )
       SELECT * FROM recent UNION ALL
       SELECT max(seq), 'agent.message ' || right(string_agg(chunk,'' ORDER BY seq),16000)
       FROM streaming HAVING count(*) > 0 ORDER BY seq`,
      [taskId],
    );
    return rows.map(({ line }) => line);
  }

  async append(
    taskId: string,
    input: SideQuestion,
    reply: Pick<SideTurn, "kind" | "text"> & { tokens: number },
  ): Promise<SideTurn> {
    const { rows } = await this.pool.query<SideTurn>(
      `INSERT INTO side_chat_turns(task_id,chat_id,id,position,question,kind,text,tokens,model,effort)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING
       RETURNING id, question, kind, text, sent, model, effort`,
      [
        taskId,
        input.chatId,
        input.id,
        input.after + 1,
        input.question,
        reply.kind,
        reply.text,
        reply.tokens,
        input.model,
        input.effort,
      ],
    );
    if (!rows[0]) throw new StoreError("conflict", "The side chat changed. Refresh and try again.");
    return rows[0];
  }
}
