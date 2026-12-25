import type pg from "pg";
import {
  parseState,
  type ReviewAnswer,
  type ReviewJobRef,
  type ReviewChat,
  type ReviewKey,
  type ReviewPin,
} from "@af/core";
import type { TaskRow } from "./rows";

type DB = Pick<pg.Pool, "query">;
export interface ReviewScope extends ReviewKey {
  instance: string;
  subject: string;
}
export interface ReviewRow {
  scope: ReviewScope;
  task_id: string;
  turn: number;
  pin: ReviewPin & { job?: ReviewJobRef };
  question: string;
  answer: ReviewAnswer | null;
}

export async function reviewTurn(db: DB, task: TaskRow) {
  if (task.options.workflow !== "conversation") return;
  return (
    await db.query<ReviewRow>("SELECT * FROM private_reviews WHERE task_id=$1 AND turn=$2", [
      task.id,
      parseState(task.state).turn,
    ])
  ).rows[0];
}

export async function reviewTask(
  db: DB,
  user: string,
  scope: ReviewScope,
  url: string,
  lock = false,
) {
  // Preserve an established chat across pushes and retargets. Only completed
  // private publication receipts are eligible for a first association.
  return (
    await db.query<TaskRow>(
      `
    SELECT t.* FROM tasks t WHERE t.requester_id=$1 AND t.options->>'workflow'='conversation'
    AND (EXISTS(SELECT FROM private_reviews r WHERE r.task_id=t.id AND r.scope=$2)
      OR (NOT EXISTS(SELECT FROM private_reviews r WHERE r.task_id=t.id)
        AND EXISTS(SELECT FROM private_publications p WHERE p.task_id=t.id
          AND receipt->>'phase'='published' AND receipt#>>'{base,provider}'='gitlab'
          -- A chat that was started on the request later did not open it.
          AND receipt->'adopted' IS NULL
          AND receipt->>'actor'=$1::uuid::text AND receipt#>>'{link,url}'=$3
          AND receipt#>>'{link,number}'=$4)))
    ORDER BY EXISTS(SELECT FROM private_reviews r WHERE r.task_id=t.id AND r.scope=$2) DESC,t.created_at DESC
    LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
      [user, scope, url, String(scope.iid)],
    )
  ).rows[0];
}

export async function reviewHistory(
  db: DB,
  user: string,
  scope: ReviewScope,
  url: string,
): Promise<ReviewChat | null> {
  const task = await reviewTask(db, user, scope, url);
  if (!task) return null;
  const busy = ["queued", "running"].includes(task.status);
  const { rows } = await db.query<ReviewRow>(
    "SELECT * FROM private_reviews WHERE task_id=$1 AND scope=$2 ORDER BY turn DESC LIMIT 50",
    [task.id, scope],
  );
  const current = parseState(task.state).turn;
  return {
    taskId: task.id,
    published: !task.options.reviewOnly,
    busy,
    turns: rows.reverse().map(({ turn, pin: { job, ...pin }, question, answer }) => ({
      turn,
      ...(job && { job }),
      pin,
      question,
      answer,
      pending: busy && turn === current && !answer,
    })),
  };
}
