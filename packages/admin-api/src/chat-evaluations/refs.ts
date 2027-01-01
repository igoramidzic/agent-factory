/** The evaluations of the chats, for whoever chooses one of them. */

import { isLong, TEST_CHATS } from "@af/chat-cases";
import type { Query } from "../database";
import { CODE, type ChatEvaluation } from "./evaluations";

/** An evaluation to choose from. */
export type ChatEvaluationRef = Pick<
  ChatEvaluation,
  "id" | "name" | "createdAt" | "model" | "person" | "judge" | "revision" | "code"
> & { finished: boolean; chats: { short: number; long: number } };

export const LONG = TEST_CHATS.filter(isLong).map(({ id }) => id);
export const isLongChat = (id: string) => LONG.includes(id);

/** All with test chats, the newest first. */
export async function chatRefs(db: Query): Promise<ChatEvaluationRef[]> {
  const { rows } = await db.query<ChatEvaluationRef>(
    `SELECT e.id,e.name,e.created_at AS "createdAt",e.model,e.person,e.judge,e.revision,
       ${CODE} AS code,c.finished,
       jsonb_build_object('short',c.short,'long',c.long) AS chats
     FROM evaluations e CROSS JOIN LATERAL (
       SELECT bool_and(t.status IN ('done','failed')) AS finished,
         count(DISTINCT t.test) FILTER (WHERE t.test=ANY($1)) AS long,
         count(DISTINCT t.test) FILTER (WHERE NOT t.test=ANY($1)) AS short
       FROM trials t WHERE t.evaluation_id=e.id) c
     WHERE e.kind='chats' ORDER BY e.created_at DESC,e.id`,
    [LONG],
  );
  return rows;
}
