import { agentMessageSchema, agentMessageText, parseState, wordsOrFiles } from "@af/core";
import type { Db } from "./db";
import { reviewTurn } from "./reviews";
import type { TaskRow } from "./rows";

/** The chat's conversation as its next turn continues it, or null. Opaque to the store. */
export async function loadTranscript(db: Db, taskId: string): Promise<unknown> {
  const { rows } = await db.query<{ messages: unknown }>(
    "SELECT messages FROM task_transcripts WHERE task_id = $1 AND role = 'author'",
    [taskId],
  );
  return rows[0]?.messages ?? null;
}

// The other roles belong to background tasks from before chats.
export async function saveTranscript(db: Db, taskId: string, messages: unknown): Promise<void> {
  await db.query(
    `INSERT INTO task_transcripts (task_id, role, messages) VALUES ($1, 'author', $2)
     ON CONFLICT (task_id, role) DO UPDATE
       SET messages = EXCLUDED.messages, updated_at = now()`,
    [taskId, JSON.stringify(withoutNul(messages))],
  );
}

/**
 * A copy without NUL characters in its strings. jsonb cannot hold them, and tool
 * output (a binary file read as text) can contain them.
 */
function withoutNul(value: unknown): unknown {
  if (typeof value === "string")
    return value.includes("\u0000") ? value.replaceAll("\u0000", "") : value;
  if (Array.isArray(value)) return value.map(withoutNul);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, withoutNul(entry)]),
    );
  }
  return value;
}

/** The history with the last answer as the requester reads it, so the agent knows what it said. */
export function withAnswer(messages: unknown, text: string): unknown {
  if (!Array.isArray(messages)) return messages;
  const last: unknown = messages.at(-1);
  if (!last || typeof last !== "object" || !("role" in last) || last.role !== "assistant")
    return messages;
  return [...(messages.slice(0, -1) as unknown[]), { ...last, content: text }];
}

/**
 * A turn that ends without an answer still marks its messages as read. Save them
 * in the same transaction, with why the turn ended: the model's history is the only
 * thing the next turn sees, and "try again" means nothing without the request.
 */
export async function keepUnfinished(db: Db, task: TaskRow, reason: string, through?: number) {
  // A review keeps its own questions and answers.
  if (
    task.options.workflow !== "conversation" ||
    task.options.reviewOnly ||
    (await reviewTurn(db, task))
  )
    return;
  const saved = await loadTranscript(db, task.id);
  const history: unknown[] = Array.isArray(saved) ? saved : [];
  const unread = await db.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM task_events
     WHERE task_id=$1 AND type='user.message' AND seq>$2 AND ($3::bigint IS NULL OR seq<=$3)
     ORDER BY seq`,
    [task.id, parseState(task.state).lastMessageSeq, through ?? null],
  );
  // Another agent's text is kept, labelled, but never as something the requester asked.
  const brief = task.parent_task_id
    ? agentMessageText({
        text: task.prompt,
        from: { kind: "parent", taskId: task.parent_task_id },
      })
    : undefined;
  const messages = [
    ...(history.length ? [] : [{ text: brief ?? wordsOrFiles(task.prompt), own: !brief }]),
    ...unread.rows.map(({ payload }) => {
      const other = agentMessageSchema.safeParse(payload).data;
      return other
        ? { text: agentMessageText(other), own: false }
        : { text: wordsOrFiles(typeof payload.text === "string" ? payload.text : ""), own: true };
    }),
  ];
  const asked = messages.map((message) => message.text).join("\n\n");
  if (!asked.trim()) return;
  const mixed = messages.some((message) => !message.own);
  // The next turn reads the pinned revision and its sources from the last message.
  const last = history.at(-1);
  const { revision, citations } = (last && typeof last === "object" ? last : {}) as {
    revision?: unknown;
    citations?: unknown;
  };
  await saveTranscript(db, task.id, [
    ...history,
    {
      role: "user",
      content: asked,
      ...(mixed && {
        own: messages
          .filter((message) => message.own)
          .map((message) => message.text)
          .join("\n\n"),
      }),
    },
    {
      role: "assistant",
      content: `[This turn ended without an answer. ${reason} The request above was not completed.]`,
      unfinished: true,
      revision,
      citations,
    },
  ]);
}
