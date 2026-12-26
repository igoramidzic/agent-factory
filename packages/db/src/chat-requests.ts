import type { ChatRequestDto } from "@af/core";
import type pg from "pg";

/** A pull or merge request a chat opened or pushed to, as far as the chat itself knows it. */
export interface PushedRequest extends Pick<
  ChatRequestDto,
  "chatId" | "provider" | "number" | "url"
> {
  repoId: string;
  /** The title it was opened with, when the chat opened it. */
  title: string | null;
  /** When the chat last pushed to it. */
  pushedAt: Date;
}

/** More than anyone has in view, so a long history doesn't become a long list of reads. */
const LIMIT = 200;

/**
 * The requests that someone's chats opened or pushed to, newest push first. One that a chat was
 * only started on is left out until the chat pushes to it. What a sub-agent pushed counts for
 * the chat that started it, which is the one people see.
 */
export async function pushedRequests(
  db: Pick<pg.Pool, "query">,
  userId: string,
): Promise<PushedRequest[]> {
  const { rows } = await db.query<PushedRequest>(
    `WITH pushed AS (
       SELECT COALESCE(t.parent_task_id,t.id) AS chat, p.policy#>>'{repo,id}' AS repo,
              p.receipt#>>'{base,provider}' AS provider, p.receipt->'link' AS link,
              p.receipt#>>'{request,title}' AS title, (p.receipt->>'updatedAt')::timestamptz AS at
         FROM private_publications p JOIN tasks t ON t.id=p.task_id
        WHERE t.requester_id=$1 AND t.archived_at IS NULL AND p.receipt->>'phase'='published'
          AND p.receipt->'link' IS NOT NULL AND p.receipt->'adopted' IS NULL
       UNION ALL
       SELECT COALESCE(t.parent_task_id,t.id), r.id::text, r.scm_provider, t.result, NULL,
              COALESCE(t.finished_at,t.updated_at)
         FROM tasks t JOIN repos r ON r.id=t.repo_id
        WHERE t.requester_id=$1 AND t.archived_at IS NULL AND t.result->>'kind'='pull_request'
     )
     SELECT chat AS "chatId", repo AS "repoId", provider, (link->>'number')::int AS number,
            link->>'url' AS url, max(title) AS title, max(at) AS "pushedAt"
       FROM pushed WHERE provider IN ('github','gitlab')
      GROUP BY 1,2,3,4,5 ORDER BY max(at) DESC, url LIMIT ${LIMIT}`,
    [userId],
  );
  return rows;
}
