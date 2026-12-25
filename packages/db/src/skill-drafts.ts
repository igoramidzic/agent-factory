import {
  skillLimits,
  StoreError,
  type Skill,
  type SkillDraft,
  type SkillDraftDecision,
  type SkillDraftRef,
} from "@af/core";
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
export type ProposeSkillResult =
  { draft: SkillDraftRef } | { refused: "taken" | "full" | "gone" | "decided" };

const latest =
  "NOT EXISTS (SELECT 1 FROM skill_drafts n WHERE n.task_id=d.task_id AND n.turn>d.turn)";
const columns = `d.id, d.name, d.description, d.instructions, d.base_version IS NOT NULL AS revision,
  CASE WHEN d.status='pending' AND NOT (${latest}) THEN 'replaced' ELSE d.status END AS status`;

/** Skills agents wrote in chats. Callers check whose chat it is. */
export class SkillDrafts {
  constructor(private readonly pool: pg.Pool) {}

  /** Oldest first. */
  async list(taskId: string): Promise<SkillDraft[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${columns} FROM skill_drafts d WHERE d.task_id=$1 ORDER BY d.turn`,
      [taskId],
    );
    return rows;
  }

  async latest(taskId: string): Promise<SkillDraft | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${columns} FROM skill_drafts d WHERE d.task_id=$1 ORDER BY d.turn DESC LIMIT 1`,
      [taskId],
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

  /** The caller runs it in a transaction, so a skill that cannot be saved leaves its draft open. */
  static async decide(
    db: Db,
    chat: { taskId: string; userId: string },
    decision: SkillDraftDecision,
  ): Promise<SkillDraft> {
    const { rows: open } = await db.query<{ skill_id: string | null; base_version: number | null }>(
      `SELECT d.skill_id, d.base_version FROM skill_drafts d
       WHERE d.id=$1 AND d.task_id=$2 AND d.status='pending' AND ${latest} FOR UPDATE`,
      [decision.id, chat.taskId],
    );
    const draft = open[0];
    if (!draft)
      throw new StoreError(
        "conflict",
        "This draft is no longer open. Check the chat for its state.",
      );
    if (decision.decision === "dismiss")
      await db.query("UPDATE skill_drafts SET status='dismissed' WHERE id=$1", [decision.id]);
    else {
      // The skill it was to change can be deleted by now. Then this makes a new one.
      const { skill_id: id, base_version: version } = draft;
      if (id && version) {
        const { rowCount } = await db.query(
          "SELECT 1 FROM skills WHERE id=$1 AND version<>$2 FOR UPDATE",
          [id, version],
        );
        if (rowCount)
          throw new StoreError(
            "conflict",
            "You changed this skill after the agent read it. Ask the agent for a new draft.",
          );
      }
      const saved = await UserSkills.save(
        db,
        chat.userId,
        id && version ? { ...decision.skill, id, version } : decision.skill,
      );
      await db.query(
        `UPDATE skill_drafts SET status='saved', skill_id=$2, name=$3, description=$4,
           instructions=$5 WHERE id=$1`,
        [decision.id, saved.id, saved.name, saved.description, saved.instructions],
      );
    }
    const { rows } = await db.query<Row>(`SELECT ${columns} FROM skill_drafts d WHERE d.id=$1`, [
      decision.id,
    ]);
    return rows[0]!;
  }
}
