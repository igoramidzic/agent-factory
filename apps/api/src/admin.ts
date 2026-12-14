/**
 * Operator commands. These talk to the database directly, so they run where the
 * database credentials live, not through the public API.
 *
 *   admin migrate
 *   admin sync
 *   admin user add <email> [--name <name>] [--admin] [--github <login>]
 *   admin token create <email> [--name <label>]
 *   admin token revoke <email>
 */

import { parseArgs } from "node:util";
import { loadDotEnv, loadEnv } from "@af/core";
import { PgStore, createPool, migrate } from "@af/db";
import { generateToken, hashToken } from "./auth";
import { syncCatalogFile } from "./bootstrap";

const USAGE = `Usage:
  admin migrate                                  apply pending database migrations
  admin sync                                     load the catalog file into the database
  admin user add <email> [--name N] [--admin] [--github LOGIN]
  admin token create <email> [--name LABEL]      print a new API token (shown once)
  admin token revoke <email>                     revoke all of a user's tokens`;

class UsageError extends Error {}

loadDotEnv();
const env = loadEnv();
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    admin: { type: "boolean", default: false },
    github: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const pool = createPool(env.DATABASE_URL, { auth: env.AF_DB_AUTH, schema: env.AF_DB_SCHEMA });
const store = new PgStore(pool);

async function userByEmail(email: string | undefined) {
  if (!email) throw new UsageError("An email address is required.");
  const user = await store.findUserByEmail(email);
  if (!user)
    throw new UsageError(`No user with email ${email}. Create one with: admin user add ${email}`);
  return user;
}

async function run(): Promise<void> {
  const command = positionals.slice(0, 2).join(" ");
  if (values.help || positionals.length === 0) {
    console.log(USAGE);
    return;
  }
  if (positionals[0] === "migrate") {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
    return;
  }
  if (positionals[0] === "sync") {
    const result = await syncCatalogFile(pool, env);
    if (!result) throw new UsageError(`No catalog file found at ${env.AF_CONFIG_PATH}.`);
    console.log(
      `Synced ${result.path}: ${result.tlas} TLAs, ${result.repos} repos, ${result.users} users.`,
    );
    for (const warning of result.warnings) console.log(`warning: ${warning}`);
    return;
  }
  if (command === "user add") {
    const email = positionals[2];
    if (!email) throw new UsageError("An email address is required.");
    const existing = await store.findUserByEmail(email);
    const user = await store.upsertUser({
      email,
      displayName: values.name ?? existing?.displayName ?? email.split("@")[0]!,
      isAdmin: values.admin || (existing?.isAdmin ?? false),
      scmLogins: { ...existing?.scmLogins, ...(values.github ? { github: values.github } : {}) },
    });
    console.log(`${existing ? "Updated" : "Created"} user ${user.email} (${user.id}).`);
    return;
  }
  if (command === "token create") {
    const user = await userByEmail(positionals[2]);
    const token = generateToken();
    await store.createApiToken({
      userId: user.id,
      name: values.name ?? "cli",
      tokenHash: hashToken(token),
    });
    console.error(`API token for ${user.email}. It is not stored and cannot be shown again:`);
    console.log(token);
    return;
  }
  if (command === "token revoke") {
    const user = await userByEmail(positionals[2]);
    console.log(`Revoked ${await store.revokeApiTokens(user.id)} token(s) for ${user.email}.`);
    return;
  }
  throw new UsageError(`Unknown command "${positionals.join(" ")}".`);
}

try {
  await run();
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
} finally {
  await store.close();
  await pool.end();
}
