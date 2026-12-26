import type pg from "pg";
import {
  initialState,
  parseState,
  type ReviewAnswer,
  type ReviewChat,
  type ReviewJobRef,
  type ReviewKey,
  type ReviewPin,
  type ReviewQuestion,
  StoreError,
} from "@af/core";
import { type Db, transaction } from "./db";
import { conflict } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { checkCapacity, insertTask } from "./new-chats";
import type { TaskRow } from "./rows";
import { isTerminal, unlocked } from "./tasks";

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

export async function reviewTurn(db: Db, task: TaskRow) {
  if (task.options.workflow !== "conversation") return;
  return (
    await db.query<ReviewRow>("SELECT * FROM private_reviews WHERE task_id=$1 AND turn=$2", [
      task.id,
      parseState(task.state).turn,
    ])
  ).rows[0];
}

export async function reviewTask(
  db: Db,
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
  db: Db,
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

/** Asks about a merge request in the chat that belongs to it, or in one of its own. */
export async function askReview(
  pool: pg.Pool,
  user: string,
  scope: ReviewScope,
  url: string,
  input: ReviewQuestion,
  limit?: number,
) {
  // Store only the selected job IDs alongside its MR pin. No trace or excerpt.
  const pin = input.job ? { ...input.pin, job: input.job } : input.pin;
  return transaction(pool, async (db) => {
    await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
    const prior = await db.query<{ task_id: string; turn: number; same: boolean }>(
      "SELECT task_id,turn,scope=$3 AND pin=$4 AND question=$5 AS same FROM private_reviews WHERE requester_id=$1 AND request_id=$2",
      [user, input.requestId, scope, pin, input.question],
    );
    if (prior.rows[0]) {
      if (!prior.rows[0].same) conflict();
      return { taskId: prior.rows[0].task_id, turn: prior.rows[0].turn };
    }
    const task = await reviewTask(db, user, scope, url, true);
    if (task) {
      await unlocked(db, task);
      if (!isTerminal(task.status))
        throw new StoreError("conflict", "Wait for the current turn to finish.");
    }
    if (limit !== undefined) await checkCapacity(db, user, limit);
    let taskId: string,
      turn = 1;
    if (task) {
      taskId = task.id;
      turn = parseState(task.state).turn + 1;
      // Do not clear the original coding pin, even during a read-only rollout.
      await db.query(
        `UPDATE tasks SET status='queued',state=jsonb_set(state,'{turn}',to_jsonb($2::int)),
        error=NULL,finished_at=NULL,cancel_requested=false,attempts=0,updated_at=now(),queued_at=now()
        WHERE id=$1`,
        [taskId, turn],
      );
      await insertEvent(db, taskId, "task.status", { status: "queued" });
      await notifyQueued(db);
    } else {
      const { project, iid } = scope;
      taskId = (
        await insertTask(db, {
          requesterId: user,
          title: "Review !" + iid,
          prompt: "Open Reviews to read this conversation.",
          state: initialState(),
          options: { workflow: "conversation", reviewOnly: { project, iid } },
        })
      ).id;
    }
    await db.query(
      "INSERT INTO private_reviews(task_id,turn,requester_id,request_id,scope,pin,question) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [taskId, turn, user, input.requestId, scope, pin, input.question],
    );
    return { taskId, turn };
  });
}
