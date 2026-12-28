import type { Db } from "./db";

export interface FoundChat {
  id: string;
  /** The newest message with the text. Absent where the title has it, or only the repository or ID. */
  message?: {
    /** The event that holds it. 0 is the message that started the chat. */
    seq: number;
    text: string;
  };
}

/** What a message says in the chat. An answer that proposes a plan shows only the plan. */
const SAID = `CASE e.type
  WHEN 'user.message' THEN coalesce(e.payload->>'text', e.payload->>'message')
  ELSE coalesce((e.payload->'plan'->>'title') || E'\\n\\n' || (e.payload->'plan'->>'text'),
                e.payload->>'summary') END`;

/**
 * A person's chats with this text in the title or in what was asked and answered, also archived
 * ones and sub-agents. What the agent did along the way, such as its commands and their output,
 * is left out: it is most of a chat's history and would match nearly anything. Titles come first,
 * then messages, then repositories and IDs, each with the latest work first.
 */
export async function searchChats(
  db: Db,
  userId: string,
  search: string,
  limit: number,
): Promise<FoundChat[]> {
  const { rows } = await db.query<{ id: string; seq: string | null; text: string | null }>(
    `WITH mine AS (
       SELECT t.id, t.prompt, t.created_at, t.title ILIKE $2 AS titled,
         t.id::text ILIKE $2 OR EXISTS (
           SELECT 1 FROM repos r JOIN tlas a ON a.id=r.tla_id
           WHERE r.id=t.repo_id AND (r.slug ILIKE $2 OR a.key || '/' || r.name ILIKE $2)) AS named,
         CASE WHEN t.status IN ('queued','running') THEN now()
              ELSE coalesce(t.finished_at, t.created_at) END AS at
       FROM tasks t WHERE t.requester_id=$1
     ), said AS (
       SELECT DISTINCT ON (e.task_id) e.task_id, e.seq
       FROM mine JOIN task_events e ON e.task_id=mine.id
       WHERE NOT mine.titled AND e.type IN ('user.message','task.completed') AND ${SAID} ILIKE $2
         -- What a sub-agent reports is read in its own chat.
         AND e.payload->'from'->>'kind' IS DISTINCT FROM 'agent'
         -- A review's answer stays with the review. Its chat only says that there is one.
         AND NOT (e.type='task.completed' AND EXISTS (
           SELECT 1 FROM private_reviews r
           WHERE r.task_id=e.task_id AND r.turn=(e.payload->>'turn')::int))
       ORDER BY e.task_id, e.seq DESC
     ), found AS (
       SELECT mine.*, coalesce(said.seq, CASE WHEN NOT titled AND prompt ILIKE $2 THEN 0 END) AS seq
       FROM mine LEFT JOIN said ON said.task_id=mine.id
     )
     SELECT found.id, found.seq, CASE WHEN found.seq=0 THEN found.prompt ELSE ${SAID} END AS text
     FROM found LEFT JOIN task_events e ON e.seq=found.seq
     WHERE titled OR found.seq IS NOT NULL OR named
     ORDER BY titled DESC, found.seq IS NOT NULL DESC, at DESC, found.created_at DESC,
       found.id DESC LIMIT $3`,
    // What someone types is text, not a pattern.
    [userId, `%${search.replace(/[\\%_]/g, "\\$&")}%`, limit],
  );
  return rows.map(({ id, seq, text }) => ({
    id,
    ...(seq !== null && text !== null && { message: { seq: Number(seq), text } }),
  }));
}
