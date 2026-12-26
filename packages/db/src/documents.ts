import type pg from "pg";
import {
  type DocumentContent,
  type DocumentDto,
  documentLimits,
  pendingSections,
  type SaveDocumentResult,
} from "@af/core";
import type { Db } from "./db";

interface Row {
  id: string;
  name: string;
  title: string;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const pending = (name: string, content: string) => {
  const { length } = pendingSections(name, content);
  return length ? { pending: length } : {};
};

/** What chats' agents wrote. Callers check who may read a chat before asking for its documents. */
export class ChatDocuments {
  constructor(private readonly pool: pg.Pool) {}

  async list(taskId: string): Promise<DocumentDto[]> {
    const { rows } = await this.pool.query<Row & { content: string }>(
      `SELECT d.*, v.content FROM documents d
       JOIN document_versions v ON v.document_id=d.id AND v.version=d.version
       WHERE d.task_id=$1 ORDER BY d.created_at, d.id`,
      [taskId],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      title: row.title,
      version: row.version,
      characters: row.content.length,
      ...pending(row.name, row.content),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  /** Without a version, the latest. `document` is its ID, or its name in the chat. */
  async read(
    taskId: string,
    document: { id: string } | { name: string },
    version?: number,
  ): Promise<DocumentContent | null> {
    const byId = "id" in document;
    const { rows } = await this.pool.query<Row & { content: string }>(
      `SELECT d.id, d.name, v.title, v.version, v.content FROM documents d
       JOIN document_versions v ON v.document_id=d.id AND v.version=coalesce($3::int, d.version)
       WHERE d.task_id=$1 AND ${byId ? "d.id=$2::uuid" : "lower(d.name)=lower($2)"}`,
      [taskId, byId ? document.id : document.name, version ?? null],
    );
    const row = rows[0];
    if (!row) return null;
    const versions = await this.pool.query<{ version: number; created_at: Date }>(
      "SELECT version, created_at FROM document_versions WHERE document_id=$1 ORDER BY version",
      [row.id],
    );
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      version: row.version,
      content: row.content,
      ...pending(row.name, row.content),
      versions: versions.rows.map((v) => ({
        version: v.version,
        createdAt: v.created_at.toISOString(),
      })),
    };
  }

  /**
   * Adds a version, or fills in the latest while it still has sections to be written.
   * The caller holds the chat's row, so saves to one chat never overlap.
   */
  static async save(
    db: Db,
    taskId: string,
    input: { name: string; title: string; content: string; base?: number },
  ): Promise<SaveDocumentResult> {
    const { name, title, content, base } = input;
    const found = await db.query<Row & { content: string }>(
      `SELECT d.*, v.content FROM documents d
       JOIN document_versions v ON v.document_id=d.id AND v.version=d.version
       WHERE d.task_id=$1 AND lower(d.name)=lower($2)`,
      [taskId, name],
    );
    const current = found.rows[0];
    if (base !== undefined && current?.version !== base) return { refused: "changed" };
    const saved = (row: Pick<Row, "id" | "name" | "version">) => ({
      id: row.id,
      name: row.name,
      title,
      version: row.version,
      characters: content.length,
      ...pending(name, content),
    });
    // A turn that starts over after a crash writes the same text again.
    if (current?.content === content && current.title === title)
      return { saved: saved(current), unchanged: true };
    if (current && pendingSections(name, current.content).length) {
      await db.query("UPDATE documents SET title=$2, updated_at=now() WHERE id=$1", [
        current.id,
        title,
      ]);
      await db.query(
        "UPDATE document_versions SET title=$3, content=$4 WHERE document_id=$1 AND version=$2",
        [current.id, current.version, title, content],
      );
      return { saved: saved(current) };
    }
    if (current && current.version >= documentLimits.versions) return { refused: "versions" };
    if (!current) {
      const { rows } = await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM documents WHERE task_id=$1",
        [taskId],
      );
      if (rows[0]!.count >= documentLimits.perChat) return { refused: "documents" };
    }
    const { rows } = current
      ? await db.query<Row>(
          `UPDATE documents SET title=$2, version=version+1, updated_at=now()
           WHERE id=$1 RETURNING *`,
          [current.id, title],
        )
      : await db.query<Row>(
          "INSERT INTO documents (task_id, name, title, version) VALUES ($1,$2,$3,1) RETURNING *",
          [taskId, name, title],
        );
    const row = rows[0]!;
    await db.query(
      "INSERT INTO document_versions (document_id, version, title, content) VALUES ($1,$2,$3,$4)",
      [row.id, row.version, title, content],
    );
    return { saved: saved(row) };
  }
}
