import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import type { TestContext } from "vitest";
import { migrations } from "../src/database";
import { TrialStore } from "../src/store";

/** Tests that run at the same time each have a hook of their own to put their things away. */
export type Finished = Pick<TestContext, "onTestFinished">;

/** A database for one test, with the tables of the evaluator. */
export async function evaluatorDatabase({ onTestFinished }: Finished) {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "chat_evaluator", max: 4 });
  onTestFinished(async () => {
    await pool.end();
    await drop();
  });
  await migrate(pool, migrations);
  return { databaseUrl, pool, store: new TrialStore(pool) };
}

/** Puts test chats in line, and says which evaluation they are of. */
export async function addEvaluation(
  { pool }: Pick<Awaited<ReturnType<typeof evaluatorDatabase>>, "pool">,
  tests: string[],
  { kind = "chats", tries = 1 }: { kind?: "chats" | "judges"; tries?: number } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO evaluations(kind,model,person,judge,tries)
     VALUES($1,'anthropic:claude','test:person','test:judge',$2) RETURNING id`,
    [kind, tries],
  );
  const { id } = rows[0]!;
  for (const [index, test] of tests.entries())
    await pool.query("INSERT INTO trials(evaluation_id,position,test) VALUES($1,$2,$3)", [
      id,
      index + 1,
      test,
    ]);
  return id;
}
