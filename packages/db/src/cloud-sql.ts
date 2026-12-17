import type { Env } from "@af/core";
import { AuthTypes, Connector, IpAddressTypes } from "@google-cloud/cloud-sql-connector";
import pg from "pg";
import { compareSchema } from "./migrate";
import { createPool, poolOptions } from "./pool";

/** The API and dispatcher are trusted. Only the separate migration job owns DDL. */
export async function openDatabase(
  env: Env,
  role: "service" | "operator",
  makeConnector: () => Pick<Connector, "getOptions" | "close"> = () => new Connector(),
) {
  if (!env.AF_CLOUD_SQL_INSTANCE) {
    const pool = createPool(env.DATABASE_URL, poolOptions(env));
    return { pool, close: () => pool.end() };
  }

  if (role === "service") {
    const runner = env.AF_RUNNER_SERVICE_ACCOUNT;
    if (
      !runner ||
      !/^[a-z0-9-]+@[a-z0-9-]+[.]iam[.]gserviceaccount[.]com$/.test(runner) ||
      runner === env.AF_DB_USER + ".gserviceaccount.com" ||
      !env.AF_RUNNER_CLOUD_RUN_JOB
    ) {
      throw new Error(
        "Cloud SQL needs AF_RUNNER_CLOUD_RUN_JOB and a separate AF_RUNNER_SERVICE_ACCOUNT.",
      );
    }
    if (env.AF_GITLAB_SIGNIN && (env.AF_SECRET_KEY?.length ?? 0) < 32) {
      throw new Error("Supply a persistent AF_SECRET_KEY from Secret Manager for GitLab sign-in.");
    }
  }

  const connector = makeConnector();
  let pool: pg.Pool | undefined;
  const close = async () => {
    try {
      await pool?.end();
    } finally {
      connector.close();
    }
  };
  try {
    const transport = await connector.getOptions({
      instanceConnectionName: env.AF_CLOUD_SQL_INSTANCE,
      ipType: IpAddressTypes.PRIVATE,
      authType: AuthTypes.IAM,
    });
    pool = new pg.Pool({
      ...transport,
      user: env.AF_DB_USER!,
      database: env.AF_DB_NAME!,
      // The connector authenticates and encrypts the stream itself.
      ssl: false,
      options: `-c search_path=${env.AF_DB_SCHEMA}`,
      max: role === "operator" ? 2 : env.AF_DB_POOL_MAX,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      lock_timeout: 10_000,
      statement_timeout: role === "operator" ? 300_000 : 30_000,
      idle_in_transaction_session_timeout: 30_000,
    });
    pool.on("error", (error) => process.emitWarning("Idle Cloud SQL connection lost", error.name));
    if (role === "service") {
      const { rows } = await pool.query<{ schema: string | null; ddl: boolean }>(
        `SELECT current_schema() AS schema,
                has_schema_privilege(current_schema(), 'CREATE') AS ddl`,
      );
      if (rows[0]?.schema !== env.AF_DB_SCHEMA || rows[0]?.ddl) {
        throw new Error("Cloud SQL runtime needs USAGE without CREATE on the configured schema.");
      }
      const { missing } = await compareSchema(pool);
      if (missing.length)
        throw new Error(`Run the migration job before startup. Missing: ${missing.join(", ")}`);
    }
    return { pool, close };
  } catch (error) {
    await close();
    throw error;
  }
}
