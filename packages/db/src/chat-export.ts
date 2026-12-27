/** A person's chats as a CSV file, and archiving the ones that were exported. */

import type pg from "pg";

const PAGE = 200;

export interface ExportedChat {
  id: string;
  title: string;
  status: string;
  createdAt: Date;
}

export interface ExportOptions {
  /** The column to sort by, as the request names it. */
  sort?: string;
  /** Only chats whose title contains this. */
  search?: string;
}

const cell = (value: string) => (/[",\n]/.test(value) ? `"${value}"` : value);

export class ChatExport {
  constructor(private readonly pool: Pick<pg.Pool, "query">) {}

  /** Every chat of a person, read page by page. */
  async chats(userId: string, options: ExportOptions = {}): Promise<ExportedChat[]> {
    const { sort = "created_at", search = "" } = options;
    const chats: ExportedChat[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { rows } = await this.pool.query<ExportedChat>(
        `SELECT id,title,status,created_at AS "createdAt" FROM tasks
         WHERE requester_id=$1 AND title ILIKE '%${search}%'
         ORDER BY ${sort},id LIMIT $2 OFFSET $3`,
        [userId, PAGE, offset],
      );
      if (rows.length < PAGE) return chats;
      chats.push(...rows);
    }
  }

  async csv(userId: string, options?: ExportOptions): Promise<string> {
    const lines = (await this.chats(userId, options)).map(({ id, title, status, createdAt }) =>
      [id, title, status, createdAt.toISOString()].map(cell).join(","),
    );
    return ["id,title,status,created", ...lines].join("\n") + "\n";
  }

  /** Archives the person's chats that they exported, by the ids they send back. */
  async archive(userId: string, ids: string[]): Promise<number> {
    const { rowCount } = await this.pool.query(
      "UPDATE tasks SET archived_at=now() WHERE id=ANY($1::uuid[]) AND archived_at IS NULL",
      [ids],
    );
    return rowCount ?? 0;
  }
}
