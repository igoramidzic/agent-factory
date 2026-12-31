/** One test chat with all that was said, done and graded in it. */

import {
  PAIRS,
  QUALITIES,
  requirementsOf,
  TEST_CHATS,
  type Evidence,
  type Moment,
  type Step,
} from "@af/chat-cases";
import type { Database } from "../database";
import { NotFound } from "../http";
import type { ChatEvaluation } from "./evaluations";
import { momentsFrom, momentsIn } from "./moments";
import { tryOf, type ChatArea, type ChatTry } from "./results";
import { isRight } from "./score";
import { trialsWhere, type ChatGrade, type ChatTrial, type ChatVerdict } from "./trials";

export interface ChatTrialDetail extends Omit<ChatTrial, "test" | "evaluation" | "grades"> {
  evaluation: Pick<
    ChatEvaluation,
    "id" | "kind" | "name" | "createdAt" | "model" | "person" | "judge"
  >;
  test: {
    id: string;
    title: string;
    area: ChatArea;
    long: boolean;
    /** What the person was to write. Empty in a long one. */
    steps: Step[];
    /** What the person of a long one wanted, in order. */
    topics: string[];
    /** What the judge has to say something about once the chat is over. */
    judged: { text: string; guide: string; quality: string | null }[];
  };
  /** What happened, in order. It grows while the chat goes on. */
  moments: Moment[];
  /** Whether it is known who wrote what, and when. It is not for chats from before that was kept. */
  told: boolean;
  grades: (ChatGrade & {
    /** What the judge was told on top. Null: the test chat asks for something else by now. */
    guide: string | null;
  })[];
  /** Null: it is not over. */
  right: boolean | null;
  /** What a judge should have said, when it is tried. */
  expected: ChatVerdict | null;
  evidence: Evidence | null;
  startedAt: Date | null;
  /** All tries of this test chat in the evaluation. */
  siblings: ChatTry[];
}

/** What the judge is told about each requirement on top, by its words. */
export const GUIDES: ReadonlyMap<string, string> = new Map(
  [
    ...TEST_CHATS.flatMap(({ talk }) => (talk ? requirementsOf(talk) : [])),
    ...PAIRS.map(({ requirement }) => requirement),
  ].map(({ text, guide }) => [text, guide]),
);

export function describeChatTrial(database: Database, id: string): Promise<ChatTrialDetail> {
  return database.read("evaluator", async (db) => {
    const { rows } = await db.query<
      {
        trial: string;
        evidence: Evidence | null;
        startedAt: Date | null;
      } & ChatTrialDetail["evaluation"]
    >(
      `SELECT t.id AS trial,t.evidence,t.started_at AS "startedAt",e.id,e.kind,e.name,
         e.created_at AS "createdAt",e.model,e.person,e.judge
       FROM trials t JOIN evaluations e ON e.id=t.evaluation_id WHERE t.id=$1`,
      [id],
    );
    const [found] = rows;
    if (!found)
      throw new NotFound("There is no such test chat. Somebody may have deleted its evaluation.");
    const { trial: _, evidence, startedAt, ...evaluation } = found;
    const all = await trialsWhere(db, "e.id=$1 AND t.test=(SELECT test FROM trials WHERE id=$2)", [
      evaluation.id,
      id,
    ]);
    const { test: testId, evaluation: __, grades, ...trial } = all.find((one) => one.id === id)!;
    const test = TEST_CHATS.find((one) => one.id === testId);
    const [pairId, side] = testId.split("/");
    const pair = side ? PAIRS.find((one) => one.id === pairId) : undefined;
    const told = await momentsIn(db, id);
    // The judge can be told of where the chat itself is not.
    const isTold = told.some(({ kind }) => kind !== "look");
    return {
      ...trial,
      evaluation,
      evidence,
      told: isTold,
      moments: isTold || !evidence ? told : [...momentsFrom(evidence), ...told],
      startedAt,
      test: {
        id: testId,
        title: pair?.title ?? test?.title ?? testId,
        area: test?.area ?? (trial.roles ? "long" : "answers"),
        long: !!test?.talk,
        steps: test?.steps ?? [],
        topics: (test?.talk?.topics ?? []).map((topic) =>
          "wants" in topic ? topic.wants : "They approve the plan with its button.",
        ),
        judged: pair
          ? [{ ...pair.requirement, quality: null }]
          : (test?.talk ? requirementsOf(test.talk) : []).map(({ text, guide, quality }) => ({
              text,
              guide,
              quality: QUALITIES[quality],
            })),
      },
      grades: grades.map((grade) => ({ ...grade, guide: GUIDES.get(grade.requirement) ?? null })),
      right: trial.status === "done" ? isRight(all.find((one) => one.id === id)!) : null,
      expected: side ? (side === "good" ? "met" : "missed") : null,
      siblings: all.map(tryOf),
    };
  });
}
