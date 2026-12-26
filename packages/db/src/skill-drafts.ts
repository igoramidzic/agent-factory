import { skillLimits, StoreError, type Skill, type SkillDraft, type SkillDraftRef } from "@af/core";
import type pg from "pg";
import { UserSkills } from "./skills";

type Db = Pick<pg.ClientBase, "query">;
interface Row {
  id: string;
  name: string;
  description: string;
  instructions: string;
  status: SkillDraft["status"];
  revision: boolean;
}
export type OpenSkill = SkillDraft & { turn: number; acted: boolean };
export type ProposeSkillResult =
  { draft: SkillDraftRef } | { refused: "taken" | "full" | "gone" | "decided" };

const latest =
  "NOT EXISTS (SELECT 1 FROM skill_drafts n WHERE n.task_id=d.task_id AND n.turn>d.turn)";
const columns = `d.id, d.name, d.description, d.instructions, d.base_version IS NOT NULL AS revision,
  CASE WHEN d.status='pending' AND NOT (${latest}) THEN 'replaced' ELSE d.status END AS status`;

/** Skills agents wrote in chats. Callers check whose chat it is. */
export class SkillDrafts {
  constructor(private readonly pool: Db) {}

  /** Oldest first. */
  async list(taskId: string): Promise<SkillDraft[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${columns} FROM skill_drafts d WHERE d.task_id=$1 ORDER BY d.turn`,
      [taskId],
    );
    return rows;
  }

  /** `turn`: only if that turn wrote it. */
  async latest(taskId: string, turn?: number): Promise<SkillDraft | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${columns} FROM skill_drafts d WHERE d.task_id=$1 AND d.turn=COALESCE($2,d.turn)
       ORDER BY d.turn DESC LIMIT 1`,
      [taskId, turn ?? null],
    );
    return rows[0] ?? null;
  }

  /** The one a turn can save, or that it or the turn before it saved. Its text was shown. */
  async open(taskId: string, turn: number): Promise<OpenSkill | null> {
    const { rows } = await this.pool.query<Row & { turn: number; acted: boolean }>(
      `SELECT ${columns}, d.turn, d.acted_turn IS NOT NULL AS acted FROM skill_drafts d
       WHERE d.task_id=$1 AND d.turn<$2 AND ${latest}
         AND (d.acted_turn>=$2-1 OR (d.status='pending' AND EXISTS (SELECT 1 FROM task_events e
           WHERE e.task_id=d.task_id AND e.type='task.completed' AND e.payload->>'turn'=d.turn::text)))`,
      [taskId, turn],
    );
    return rows[0] ?? null;
  }

  /** One for each turn: a second call replaces the first. The caller holds the chat's row. */
  static async propose(
    db: Db,
    chat: { taskId: string; userId: string; turn: number },
    skill: Pick<Skill, "name" | "description" | "instructions">,
    changes?: Pick<Skill, "id" | "version">,
  ): Promise<ProposeSkillResult> {
    const { rows: skills } = await db.query<{ id: string; name: string }>(
      "SELECT id, name FROM skills WHERE user_id=$1",
      [chat.userId],
    );
    if (changes && !skills.some(({ id }) => id === changes.id)) return { refused: "gone" };
    if (skills.some(({ id, name }) => name === skill.name && id !== changes?.id))
      return { refused: "taken" };
    if (!changes && skills.length >= skillLimits.total) return { refused: "full" };
    const { rows } = await db.query<SkillDraftRef>(
      `INSERT INTO skill_drafts AS d
         (task_id, turn, name, description, instructions, skill_id, base_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (task_id, turn) DO UPDATE SET name=excluded.name,
         description=excluded.description, instructions=excluded.instructions,
         skill_id=excluded.skill_id, base_version=excluded.base_version
       WHERE d.status='pending'
       RETURNING id, name`,
      [
        chat.taskId,
        chat.turn,
        skill.name,
        skill.description,
        skill.instructions,
        changes?.id ?? null,
        changes?.version ?? null,
      ],
    );
    return rows[0] ? { draft: rows[0] } : { refused: "decided" };
  }

  /**
   * Saves it as it was shown. False: it is not open. The caller runs it in a transaction, so a
   * skill that cannot be saved leaves its draft open.
   */
  static async save(
    db: Db,
    chat: { taskId: string; userId: string; turn: number },
    draftId: string,
  ): Promise<boolean> {
    const { rows } = await db.query<
      Pick<Row, "name" | "description" | "instructions"> & {
        skill_id: string | null;
        base_version: number | null;
      }
    >(
      `SELECT d.name, d.description, d.instructions, d.skill_id, d.base_version FROM skill_drafts d
       WHERE d.id=$1 AND d.task_id=$2 AND d.turn<$3 AND d.status='pending' AND ${latest} FOR UPDATE`,
      [draftId, chat.taskId, chat.turn],
    );
    if (!rows[0]) return false;
    // The skill it was to change can be deleted by now. Then this makes a new one.
    const { skill_id: id, base_version: version, ...skill } = rows[0];
    if (id && version) {
      const { rowCount } = await db.query(
        "SELECT 1 FROM skills WHERE id=$1 AND version<>$2 FOR UPDATE",
        [id, version],
      );
      if (rowCount)
        throw new StoreError(
          "conflict",
          "The user changed this skill after you read it. Read it again and propose a new version.",
        );
    }
    const saved = await UserSkills.save(
      db,
      chat.userId,
      id && version ? { ...skill, id, version } : skill,
    );
    await db.query(
      "UPDATE skill_drafts SET status='saved', skill_id=$2, acted_turn=$3 WHERE id=$1",
      [draftId, saved.id, chat.turn],
    );
    return true;
  }
}
