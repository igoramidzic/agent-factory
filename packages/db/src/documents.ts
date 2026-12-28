import type pg from "pg";
import {
  type Artifact,
  DOCUMENT_EXTENSIONS,
  type DocumentContent,
  type DocumentDto,
  type DocumentKind,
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

interface ArtifactRow extends Row {
  chat_id: string;
  chat_title: string;
  parent_task_id: string | null;
  agent_name: string | null;
  agent_ordinal: number | null;
  archived: boolean;
  exact_time: string;
}
const ARTIFACT = `SELECT d.*, t.id AS chat_id, t.title AS chat_title, t.parent_task_id, t.agent_name,
    t.agent_ordinal, t.archived_at IS NOT NULL AS archived,
    to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact_time
  FROM documents d JOIN tasks t ON t.id=d.task_id`;
const artifact = (row: ArtifactRow): Artifact => ({
  id: row.id,
  name: row.name,
  title: row.title,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  chat: {
    id: row.chat_id,
    title: row.chat_title,
    archived: row.archived,
    ...(row.parent_task_id &&
      row.agent_name !== null && {
        agent: {
          parentId: row.parent_task_id,
          name: row.agent_name,
          ordinal: row.agent_ordinal ?? 0,
        },
      }),
  },
});

export interface ArtifactFilter {
  kind?: DocumentKind | undefined;
  search?: string | undefined;
  limit: number;
  /** Goes on after this one. */
  after?: { updatedAt: string; id: string } | undefined;
}

/**
 * What chats' agents wrote. Callers check who may read a chat before asking for its documents.
 * What takes a user finds only the documents of their own chats.
 */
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

  /** Across all chats of a person, also archived ones. What was written last comes first. */
  async listForUser(userId: string, { kind, search, limit, after }: ArtifactFilter) {
    const values: unknown[] = [userId];
    const value = (value: unknown) => "$" + values.push(value);
    const where = ["t.requester_id=$1"];
    if (kind) {
      const extension = "lower(substring(d.name FROM '[^.]*$'))";
      where.push(
        kind === "text"
          ? `${extension} <> ALL(${value(Object.values(DOCUMENT_EXTENSIONS).flat())}::text[])`
          : `${extension} = ANY(${value(DOCUMENT_EXTENSIONS[kind])}::text[])`,
      );
    }
    if (search) {
      const text = "ILIKE " + value(`%${search.replace(/[\\%_]/g, "\\$&")}%`);
      where.push(`(d.title ${text} OR d.name ${text} OR t.title ${text})`);
    }
    if (after)
      where.push(
        `(d.updated_at, d.id) < (${value(after.updatedAt)}::timestamptz, ${value(after.id)}::uuid)`,
      );
    // One more than asked for tells whether there is another page.
    const { rows } = await this.pool.query<ArtifactRow>(
      `${ARTIFACT} WHERE ${where.join(" AND ")}
       ORDER BY d.updated_at DESC, d.id DESC LIMIT ${value(limit + 1)}`,
      values,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      artifacts: page.map(artifact),
      next: last && rows.length > limit ? { updatedAt: last.exact_time, id: last.id } : null,
    };
  }

  async findForUser(userId: string, id: string): Promise<Artifact | null> {
    const { rows } = await this.pool.query<ArtifactRow>(
      `${ARTIFACT} WHERE t.requester_id=$1 AND d.id=$2`,
      [userId, id],
    );
    return rows[0] ? artifact(rows[0]) : null;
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
