import {
  builtInSkills,
  isBuiltInSkill,
  skillLimits,
  StoreError,
  type BuiltInSkill,
  type SaveSkill,
  type Skill,
  type SkillSummary,
} from "@af/core";
import type pg from "pg";

type Db = Pick<pg.ClientBase, "query">;
interface Row {
  id: string;
  name: string;
  description: string;
  instructions: string;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const summary = (row: Omit<Row, "instructions">): SkillSummary => ({
  id: row.id,
  name: row.name,
  description: row.description,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});
const mapSkill = (row: Row): Skill => ({ ...summary(row), instructions: row.instructions });

const gone = () => new StoreError("not_found", "This skill is no longer there. Refresh the list.");

/** What each person saved to use in chat. Every call names whose skills it is for. */
export class UserSkills {
  constructor(private readonly pool: pg.Pool) {}

  /** By name, without the instructions. */
  async list(userId: string): Promise<SkillSummary[]> {
    const { rows } = await this.pool.query<Omit<Row, "instructions">>(
      `SELECT id, name, description, version, created_at, updated_at
       FROM skills WHERE user_id=$1 ORDER BY name`,
      [userId],
    );
    return rows.map(summary);
  }

  async read(userId: string, id: string): Promise<Skill> {
    const { rows } = await this.pool.query<Row>("SELECT * FROM skills WHERE user_id=$1 AND id=$2", [
      userId,
      id,
    ]);
    if (!rows[0]) throw gone();
    return mapSkill(rows[0]);
  }

  /** Answers with what was deleted, so it can be put back. */
  async delete(userId: string, id: string): Promise<Skill> {
    const { rows } = await this.pool.query<Row>(
      "DELETE FROM skills WHERE user_id=$1 AND id=$2 RETURNING *",
      [userId, id],
    );
    if (!rows[0]) throw gone();
    return mapSkill(rows[0]);
  }

  /** Whether one of these is a skill of theirs, or one that comes with the app. */
  async has(userId: string, names: string[]): Promise<boolean> {
    if (!names.length) return false;
    if (names.some(isBuiltInSkill)) return true;
    const { rowCount } = await this.pool.query(
      "SELECT 1 FROM skills WHERE user_id=$1 AND name=ANY($2::text[]) LIMIT 1",
      [userId, names],
    );
    return !!rowCount;
  }

  /**
   * The skill a chat works by: the last one its requester started a message with, up to what the
   * running turn has read. It is read as it is now. Other agents' messages never name one, and a
   * name that is no skill of the requester's is ordinary text. One that comes with the app is
   * answered with its name.
   */
  async inChat(taskId: string, through: number): Promise<Skill | BuiltInSkill | null> {
    const { rows } = await this.pool.query<Row & { said: string }>(
      `SELECT s.*, said.name AS said FROM (
         SELECT seq, substring(text from '^\\s*/([a-z0-9-]+)(?:\\s|$)') AS name FROM (
         SELECT 0 AS seq, t.prompt AS text FROM tasks t
         WHERE t.id=$1 AND t.parent_task_id IS NULL
         UNION ALL
         SELECT e.seq, e.payload->>'text' FROM task_events e
         WHERE e.task_id=$1 AND e.type='user.message' AND NOT e.payload ? 'from' AND e.seq<=$2
         ) messages
       ) said
       JOIN tasks t ON t.id=$1
       LEFT JOIN skills s ON s.user_id=t.requester_id AND s.name=said.name
       WHERE s.id IS NOT NULL OR said.name=ANY($3::text[])
       ORDER BY said.seq DESC LIMIT 1`,
      [taskId, through, builtInSkills.map(({ name }) => name)],
    );
    const row = rows[0];
    return !row ? null : isBuiltInSkill(row.said) ? row.said : mapSkill(row);
  }

  /** The caller runs it in a transaction. */
  static async save(db: Db, userId: string, skill: SaveSkill): Promise<Skill> {
    // Two saves of one person take turns, so neither the limit nor a name can be passed twice.
    await db.query("SELECT 1 FROM users WHERE id=$1 FOR NO KEY UPDATE", [userId]);
    const { name, description, instructions } = skill;
    const { rows: before } = await db.query<{ id: string; name: string; version: number }>(
      "SELECT id, name, version FROM skills WHERE user_id=$1",
      [userId],
    );
    const id = "id" in skill ? skill.id : undefined;
    if (id) {
      const current = before.find((other) => other.id === id);
      if (!current) throw gone();
      if ("version" in skill && current.version !== skill.version)
        throw new StoreError(
          "conflict",
          "This skill was changed in the meantime. Refresh and review the latest version.",
        );
    }
    if (before.some((other) => other.name === name && other.id !== id))
      throw new StoreError("conflict", `You already have a skill named ${name}.`);
    if (!id && before.length >= skillLimits.total)
      throw new StoreError(
        "conflict",
        `You have ${skillLimits.total} skills, which is the most there can be. Delete one first.`,
      );
    const { rows } = id
      ? await db.query<Row>(
          `UPDATE skills SET name=$3, description=$4, instructions=$5, version=version+1,
             updated_at=now()
           WHERE user_id=$1 AND id=$2 RETURNING *`,
          [userId, id, name, description, instructions],
        )
      : await db.query<Row>(
          `INSERT INTO skills (user_id, name, description, instructions)
           VALUES ($1, $2, $3, $4) RETURNING *`,
          [userId, name, description, instructions],
        );
    return mapSkill(rows[0]!);
  }
}
