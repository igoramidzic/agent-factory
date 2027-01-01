/** What there is to choose from for a new evaluation, with what each test chat took the last times. */

import {
  AREAS,
  isLong,
  NEEDS,
  PAIRS,
  QUALITIES,
  requirementsOf,
  TEST_CHATS,
  versionOf,
  type Need,
  type Quality,
} from "@af/chat-cases";
import type { Database } from "../database";
import { grouped } from "../evaluations/statistics";
import type { ChatRoles } from "./evaluations";
import type { ChatArea } from "./results";
import { hasTables, trialsWhere, useOf, type ChatTrial, type ChatUse } from "./trials";

/** What can be tested. */
export interface TestInfo {
  id: string;
  title: string;
  area: ChatArea;
  long: boolean;
  /** What the machine needs for it. */
  needs: string[];
  /** What the test itself looks at, in words. */
  checks: string[];
  /** Only of a long one. */
  talk: {
    person: string;
    knows: string[];
    topics: { text: string; says: string | null }[];
    judged: { text: string; quality: string }[];
  } | null;
  /** What it took the last times, on average. Null: nobody has held it yet. */
  use: ChatUse | null;
}

export interface ChatSetup extends ChatModels {
  areas: { id: ChatArea; name: string }[];
  qualities: { id: Quality; name: string }[];
  tests: TestInfo[];
  /** Chats whose grade is known, two of each pair. */
  labelled: number;
  /** What a judge takes for one of those. */
  judging: ChatUse | null;
  /** Who played the person and graded last, which makes the next one comparable. */
  last: Pick<ChatRoles, "person" | "judge"> | null;
}

/** The models that people can choose in a chat. */
export interface ChatModels {
  available: string[];
  /** The one that chats begin with. */
  usual: string;
}

/** The mean of what several trials used. */
function usual(trials: ChatTrial[]): ChatUse | null {
  if (!trials.length) return null;
  const mean = (value: number) => Math.round(value / trials.length);
  const all = useOf(trials);
  const each = ({ input, output, cached }: ChatUse["agent"]) => ({
    input: mean(input),
    output: mean(output),
    cached: mean(cached),
  });
  return { agent: each(all.agent), person: each(all.person), judge: each(all.judge) };
}

export function chatSetup(database: Database, models: ChatModels): Promise<ChatSetup> {
  return database.read("evaluator", async (db) => {
    const there = await hasTables(db);
    const recent = there
      ? await trialsWhere(
          db,
          `t.status='done' AND t.evaluation_id IN
             (SELECT id FROM evaluations ORDER BY created_at DESC LIMIT 10)`,
        )
      : [];
    const { rows } = there
      ? await db.query<Pick<ChatRoles, "person" | "judge">>(
          `SELECT person,judge FROM evaluations WHERE kind='chats' AND judge IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
        )
      : { rows: [] };
    const held = grouped(recent, ({ test }) => test);
    return {
      available: [...new Set([models.usual, ...models.available])],
      usual: models.usual,
      areas: Object.entries(AREAS).map(([id, name]) => ({ id: id as ChatArea, name })),
      qualities: Object.entries(QUALITIES).map(([id, name]) => ({ id: id as Quality, name })),
      tests: TEST_CHATS.map((test): TestInfo => {
        const { id, title, area, needs = [], checks, talk } = test;
        const version = versionOf(test);
        return {
          id,
          title,
          area,
          long: isLong(test),
          needs: needs.map((need: Need) => NEEDS[need]),
          checks: checks.map(({ text }) => text),
          talk: talk
            ? {
                person: talk.person,
                knows: talk.knows,
                topics: talk.topics.map((topic) =>
                  "wants" in topic
                    ? { text: topic.wants, says: topic.says ?? null }
                    : { text: "They approve the plan with its button.", says: null },
                ),
                judged: requirementsOf(talk).map(({ text, quality }) => ({
                  text,
                  quality: QUALITIES[quality],
                })),
              }
            : null,
          use: usual((held.get(id) ?? []).filter((trial) => trial.version === version)),
        };
      }),
      labelled: 2 * PAIRS.length,
      judging: usual(recent.filter(({ test }) => test.includes("/"))),
      last: rows[0] ?? null,
    };
  });
}
