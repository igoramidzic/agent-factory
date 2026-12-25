import { randomUUID } from "node:crypto";
import {
  memoryLimits,
  type ChangeMemoriesResult,
  type MemoriesDto,
  type MemoryChanges,
  type MemoryDto,
} from "@af/core";
import type pg from "pg";

type Db = Pick<pg.ClientBase, "query">;
interface Row {
  id: string;
  text: string;
  task_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const mapMemory = (row: Row): MemoryDto => ({
  id: row.id,
  text: row.text,
  ...(row.task_id && { taskId: row.task_id }),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

async function list(db: Db, userId: string): Promise<MemoryDto[]> {
  const { rows } = await db.query<Row>(
    "SELECT * FROM memories WHERE user_id=$1 ORDER BY created_at, id",
    [userId],
  );
  return rows.map(mapMemory);
}

/** What the agent remembers about each person. Every call names whose memories it is for. */
export class UserMemories {
  constructor(private readonly pool: pg.Pool) {}

  /** One round trip, since every turn of every chat starts with it. */
  async read(userId: string): Promise<MemoriesDto> {
    const { rows } = await this.pool.query<{ enabled: boolean } & (Row | { id: null })>(
      `SELECT u.memory_enabled AS enabled, m.* FROM users u LEFT JOIN memories m ON m.user_id=u.id
       WHERE u.id=$1 ORDER BY m.created_at, m.id`,
      [userId],
    );
    return {
      enabled: rows[0]?.enabled ?? false,
      memories: rows.flatMap((row) => (row.id === null ? [] : [mapMemory(row)])),
    };
  }

  async setEnabled(userId: string, enabled: boolean): Promise<void> {
    await this.pool.query("UPDATE users SET memory_enabled=$2 WHERE id=$1", [userId, enabled]);
  }

  async clear(userId: string): Promise<void> {
    await this.pool.query("DELETE FROM memories WHERE user_id=$1", [userId]);
  }

  /**
   * Applies all changes, or none: a refusal comes before the first write. The caller runs it in
   * a transaction. `taskId` is the chat they come from. Without one the person makes the change
   * themselves, which works while memory is turned off too.
   */
  static async change(
    db: Db,
    userId: string,
    { remember, forget }: MemoryChanges,
    taskId?: string,
  ): Promise<ChangeMemoriesResult> {
    // Several chats of one person may learn something at once. They take turns.
    const user = await db.query<{ enabled: boolean }>(
      "SELECT memory_enabled AS enabled FROM users WHERE id=$1 FOR NO KEY UPDATE",
      [userId],
    );
    if (taskId && !user.rows[0]?.enabled) return { refused: "off" };
    const before = await list(db, userId);
    const removed = new Set([...forget, ...remember.flatMap(({ replaces }) => replaces)]);
    if ([...removed].some((id) => !before.some((memory) => memory.id === id)))
      return { refused: "unknown" };

    // The ID each text will have. Said before, perhaps by a turn that starts over after a
    // crash, it stays one memory. An edited one keeps its place in the list.
    const texts = new Map<string, string>();
    for (const { id, text } of before) if (!removed.has(id)) texts.set(text.toLowerCase(), id);
    const updates = new Map<string, string>();
    const inserts = new Map<string, string>();
    for (const { text, replaces } of remember) {
      const key = text.toLowerCase();
      const known = texts.get(key);
      const id =
        known ?? replaces.find((id) => !updates.has(id) && !forget.includes(id)) ?? randomUUID();
      texts.set(key, id);
      if (inserts.has(id) || !before.some((memory) => memory.id === id)) inserts.set(id, text);
      else updates.set(id, text);
    }
    const gone = [...removed].filter((id) => !updates.has(id));
    if (inserts.size && before.length - gone.length + inserts.size > memoryLimits.total)
      return { refused: "full" };

    if (gone.length)
      await db.query("DELETE FROM memories WHERE user_id=$1 AND id=ANY($2::uuid[])", [
        userId,
        gone,
      ]);
    for (const [id, text] of updates)
      await db.query(
        "UPDATE memories SET text=$3, task_id=$4, updated_at=now() WHERE user_id=$1 AND id=$2",
        [userId, id, text, taskId ?? null],
      );
    if (inserts.size)
      await db.query(
        // Those of one change keep the order they were given in.
        `INSERT INTO memories (id, user_id, text, task_id, created_at)
         SELECT id, $1, text, $4, now() + position * interval '1 microsecond'
         FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS added(id, text, position)`,
        [userId, [...inserts.keys()], [...inserts.values()], taskId ?? null],
      );
    return {
      memories: await list(db, userId),
      update: {
        saved: [...updates.keys(), ...inserts.keys()],
        forgotten: new Set(forget).size,
      },
    };
  }
}
