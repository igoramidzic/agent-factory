import type pg from "pg";
import { type ChatAttachment, type ChatFile, chatFileProblem, StoreError } from "@af/core";
import { type Db, transaction } from "./db";

export async function uploadChatFile(pool: pg.Pool, user: string, file: ChatFile) {
  return transaction(pool, async (db) => {
    // Serialize the per-user quota across tabs and API replicas.
    await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
    const { rows } = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO chat_uploads(requester_id, file)
       SELECT $1, $2 WHERE (SELECT count(*) FROM chat_uploads
         WHERE requester_id=$1 AND expires_at > now()) < 24
       RETURNING id, expires_at`,
      [user, JSON.stringify(file)],
    );
    const upload = rows[0];
    if (!upload)
      throw new StoreError(
        "invalid",
        "Too many pending uploads. Remove unused files or try again later.",
      );
    return { id: upload.id, expiresAt: upload.expires_at.toISOString() };
  });
}

export async function discardChatUpload(db: Db, user: string, id: string) {
  await db.query("DELETE FROM chat_uploads WHERE requester_id=$1 AND id=$2", [user, id]);
}

export async function sweepChatUploads(db: Db) {
  await db.query("DELETE FROM chat_uploads WHERE expires_at <= now()");
}

// Claim only after checking the request ID. A failed turn rolls back the DELETE,
// and a retry after success needs neither the original bytes nor the upload.
export async function claimUploads(
  db: Db,
  user: string,
  ids: string[],
  images: boolean,
): Promise<ChatAttachment> {
  const { rows } = await db.query<{ id: string; file: ChatFile }>(
    `DELETE FROM chat_uploads WHERE requester_id=$1 AND id=ANY($2::uuid[])
       AND expires_at > now() RETURNING id, file`,
    [user, ids],
  );
  if (rows.length !== ids.length)
    throw new StoreError("invalid", "An upload expired or is unavailable. Attach the file again.");
  const byId = new Map(rows.map(({ id, file }) => [id, file]));
  const files = ids.map((id) => byId.get(id)!);
  const problem = chatFileProblem(files);
  if (problem) throw new StoreError("invalid", problem);
  if (!images && files.some((file) => file.kind === "image"))
    throw new StoreError("invalid", "Choose a model that accepts images or remove the images.");
  return { kind: "files", files };
}

/** Private previews for one opening request or follow-up, separate from event replay. */
export async function messageFiles(
  db: Db,
  taskId: string,
  seq: number,
): Promise<ChatFile[] | null> {
  const { rows } = await db.query<{ files: ChatFile[] }>(
    `SELECT f.files FROM chat_files f JOIN task_events e ON e.seq = f.message_seq
     WHERE e.task_id = $1 AND f.message_seq = $2`,
    [taskId, seq],
  );
  return rows[0]?.files ?? null;
}
