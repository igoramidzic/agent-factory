import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import type { TestContext } from "vitest";
import { migrations } from "../src/database";
import { TrialStore } from "../src/store";

/** Tests that run at the same time each have a hook of their own to put their things away. */
export type Finished = Pick<TestContext, "onTestFinished">;

/** A database for one test, with the runner's tables. */
export async function checksDatabase({ onTestFinished }: Finished) {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "chat_checks", max: 4 });
  onTestFinished(async () => {
    await pool.end();
    await drop();
  });
  await migrate(pool, migrations);
  return { databaseUrl, pool, store: new TrialStore(pool) };
}

/** Puts test chats in line, and says which run they are of. */
export async function addRun(
  { pool }: Pick<Awaited<ReturnType<typeof checksDatabase>>, "pool">,
  tests: string[],
  { tries = 3, model = "anthropic:claude" } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO runs(name,tries) VALUES('',$1) RETURNING id",
    [tries],
  );
  const { id } = rows[0]!;
  for (const [index, test] of tests.entries())
    await pool.query(
      "INSERT INTO trials(run_id,position,model,test,repeat) VALUES($1,$2,$3,$4,1)",
      [id, index + 1, model, test],
    );
  return id;
}
