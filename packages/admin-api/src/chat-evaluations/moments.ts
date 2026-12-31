/** What happens in a test chat, as the evaluator tells it while it goes on. */

import { TEST_CHATS, type Evidence, type Moment } from "@af/chat-cases";
import type { Query } from "../database";

/** A test chat that is held right now. */
export interface ChatLive {
  /** The trial. */
  id: string;
  title: string;
  startedAt: Date;
  /** Messages of the person so far. */
  messages: number;
  /** What happened last. Null: its chat service only starts. */
  last: Moment | null;
}

/** An evaluation from before this was told has no such table until the evaluator runs again. */
async function isTold(db: Query): Promise<boolean> {
  const { rows } = await db.query<{ there: boolean }>(
    "SELECT to_regclass('moments') IS NOT NULL AS there",
  );
  return rows[0]!.there;
}

export async function momentsIn(db: Query, trial: string): Promise<Moment[]> {
  if (!(await isTold(db))) return [];
  const { rows } = await db.query<{ moment: Moment }>(
    "SELECT moment FROM moments WHERE trial_id=$1 ORDER BY at,position",
    [trial],
  );
  return rows.map(({ moment }) => moment);
}

export async function liveIn(db: Query, evaluation: string): Promise<ChatLive[]> {
  if (!(await isTold(db))) return [];
  const { rows } = await db.query<Omit<ChatLive, "title"> & { test: string }>(
    `SELECT t.id,t.test,t.started_at AS "startedAt",
       (SELECT count(*)::int FROM moments m WHERE m.trial_id=t.id AND m.moment->>'kind'='person'
         AND m.moment->>'seconds' IS NOT NULL AND m.moment->>'leaves' IS NULL) AS messages,
       (SELECT m.moment FROM moments m WHERE m.trial_id=t.id ORDER BY m.at DESC,m.position DESC
         LIMIT 1) AS last
     FROM trials t WHERE t.evaluation_id=$1 AND t.status='running' AND t.lease_until>now()
     ORDER BY t.started_at,t.position`,
    [evaluation],
  );
  return rows.map(({ test, ...one }) => ({
    ...one,
    title: TEST_CHATS.find(({ id }) => id === test)?.title ?? test,
  }));
}

/** The same from what the test kept of a chat that nobody told of: without models, times and notes. */
export function momentsFrom({ turns, calls, givenUp = [] }: Evidence): Moment[] {
  const final = turns.at(-1);
  const moments: Moment[] = turns.flatMap(
    ({ said, answer, error, cites = [], offers = [], seconds, topic }, index) => {
      const turn = index + 1;
      const last = turns[index - 1]?.topic;
      const when = { at: 0, seconds: 0, turn };
      return [
        {
          ...when,
          kind: "person",
          id: `person ${turn}`,
          by: topic && turn > 1 ? "model" : "test",
          text: said,
          ...(topic && { topic }),
          ...(topic &&
            last &&
            topic !== last && { before: givenUp.includes(last) ? "givenUp" : "settled" }),
        },
        ...calls.flatMap((call, position): Moment[] =>
          call.turn === turn ? [{ ...when, ...call, kind: "call", id: `call ${position}` }] : [],
        ),
        {
          ...when,
          kind: "answer",
          id: `answer ${turn}`,
          text: answer,
          error,
          cites,
          offers,
          took: seconds,
        },
      ] satisfies Moment[];
    },
  );
  if (!final?.topic || final.error) return moments;
  const before = givenUp.includes(final.topic) ? "givenUp" : "settled";
  const leaves: Moment = {
    kind: "person",
    id: "leaves",
    at: 0,
    seconds: 0,
    turn: turns.length + 1,
    topic: final.topic,
    by: "model",
    text: "",
    before,
    leaves: true,
  };
  return [...moments, leaves];
}
