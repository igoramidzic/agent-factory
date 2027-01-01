/** What people do to evaluations of the chats: start one, and let one go on that was stopped. */

import { isLong, PAIRS, TEST_CHATS } from "@af/chat-cases";
import { LEASE_SECONDS } from "@af/core";
import { z } from "zod";
import type { Database } from "../database";
import { goOn, leave } from "../evaluations/state";
import { Refused } from "../http";
import type { ChatRoles } from "./evaluations";

/** Those that no terminal has to itself. */
const OURS = "e.held_until IS NULL";

const model = z.string().min(1).max(200);
const base = { name: z.string().trim().max(120), tries: z.int().min(1).max(5) };
export const NEW_CHAT_EVALUATION = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("chats"),
    model,
    /** Both are needed as soon as there is a long chat. */
    person: model.nullable(),
    judge: model.nullable(),
    tests: z.array(z.string().min(1).max(100)).min(1).max(500),
  }),
  z.strictObject({ ...base, kind: z.literal("judges"), judge: model }),
]);
export type NewChatEvaluation = z.output<typeof NEW_CHAT_EVALUATION>;

/**
 * Adds an evaluation with all tries of each test chat. A short one gets more of them if it misses.
 * Everything is held once before anything is held again.
 * `held`: for a terminal, which has it to itself for as long as it shows that it is there.
 */
export function createChatEvaluation(
  database: Database,
  input: NewChatEvaluation,
  {
    by,
    available,
    works,
    held = false,
  }: { by: string | null; available: string[]; works: boolean; held?: boolean },
): Promise<{ id: string }> {
  const chats = input.kind === "chats" ? input : null;
  const wanted = new Set(chats?.tests);
  const known = TEST_CHATS.filter(({ id }) => wanted.has(id));
  if (known.length < wanted.size)
    throw new Refused("One of these test chats is not there any more. Open the form again.");
  const long = known.some(isLong);
  if (long && !(chats?.person && chats.judge))
    throw new Refused("Long chats need a model that plays the person and one that grades.");
  const roles: ChatRoles = {
    model: chats?.model ?? null,
    person: long ? chats!.person : null,
    judge: long || !chats ? input.judge : null,
  };
  for (const one of Object.values(roles) as (string | null)[])
    if (one && !available.includes(one)) throw new Refused(`${one} is not one of the models here.`);
  const tests = chats
    ? known.map(({ id }) => id)
    : PAIRS.flatMap(({ id }) => [`${id}/good`, `${id}/bad`]);
  return database.change("evaluator", async (db) => {
    if (!works && !held) await leave(db, OURS);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO evaluations(kind,name,started_by,model,person,judge,tries,held_until)
       VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(secs => $8)) RETURNING id`,
      [
        input.kind,
        input.name,
        by,
        roles.model,
        roles.person,
        roles.judge,
        input.tries,
        held ? LEASE_SECONDS : null,
      ],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(evaluation_id,position,test,repeat)
       SELECT $1::uuid,row_number() OVER (ORDER BY r.repeat,t.n)-1,t.test,r.repeat
       FROM unnest($2::text[]) WITH ORDINALITY AS t(test,n),generate_series(1,$3::int) AS r(repeat)`,
      [id, tests, input.tries],
    );
    return { id };
  });
}

/** Lets it go on here, also if a terminal had it to itself. */
export const continueChatEvaluation = (
  database: Database,
  id: string,
  { works }: { works: boolean },
): Promise<void> =>
  database.change("evaluator", async (db) => {
    if (!works) await leave(db, OURS);
    await goOn(db, id);
    await db.query("UPDATE evaluations SET held_until=NULL WHERE id=$1", [id]);
  });
