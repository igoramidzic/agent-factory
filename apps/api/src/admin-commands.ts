/** What `admin` does. See its usage below. */

import { parseArgs } from "node:util";
import type { Env } from "@af/core";
import { migrate, type PgStore } from "@af/db";
import type pg from "pg";
import { generateToken, hashToken } from "./auth";
import { syncCatalogFile } from "./bootstrap";

const USAGE = `Usage:
  admin migrate                                  apply pending database migrations
  admin sync                                     load the catalog file into the database
  admin user add <email> [--name N] [--admin] [--gitlab USERNAME]
  admin token create <email> [--name LABEL]      print a new API token (shown once)
  admin token revoke <email>                     revoke all of a user's tokens`;

class UsageError extends Error {}

/** Runs one command and returns the exit code. */
export async function runAdmin(
  args: string[],
  {
    pool,
    store,
    env,
    print,
    printError,
  }: {
    pool: pg.Pool;
    store: PgStore;
    env: Pick<Env, "AF_CONFIG_PATH">;
    print: (text: string) => void;
    /** For what must not end up in a pipe with the output. */
    printError: (text: unknown) => void;
  },
): Promise<number> {
  async function userByEmail(email: string | undefined) {
    if (!email) throw new UsageError("An email address is required.");
    const user = await store.findUserByEmail(email);
    if (!user)
      throw new UsageError(`No user with email ${email}. Create one with: admin user add ${email}`);
    return user;
  }

  async function run(): Promise<void> {
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        name: { type: "string" },
        admin: { type: "boolean", default: false },
        gitlab: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    const command = positionals.slice(0, 2).join(" ");
    if (values.help || positionals.length === 0) {
      print(USAGE);
      return;
    }
    if (positionals[0] === "migrate") {
      const applied = await migrate(pool);
      print(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
      return;
    }
    if (positionals[0] === "sync") {
      const result = await syncCatalogFile(pool, env);
      if (!result) throw new UsageError(`No catalog file found at ${env.AF_CONFIG_PATH}.`);
      print(
        `Synced ${result.path}: ${result.tlas} TLAs, ${result.repos} repos, ${result.users} users.`,
      );
      for (const warning of result.warnings) print(`warning: ${warning}`);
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
        scmLogins: { ...existing?.scmLogins, ...(values.gitlab ? { gitlab: values.gitlab } : {}) },
      });
      print(`${existing ? "Updated" : "Created"} user ${user.email} (${user.id}).`);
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
      printError(`API token for ${user.email}. It is not stored and cannot be shown again:`);
      print(token);
      return;
    }
    if (command === "token revoke") {
      const user = await userByEmail(positionals[2]);
      print(`Revoked ${await store.revokeApiTokens(user.id)} token(s) for ${user.email}.`);
      return;
    }
    throw new UsageError(`Unknown command "${positionals.join(" ")}".`);
  }

  try {
    await run();
    return 0;
  } catch (error) {
    if (!(error instanceof UsageError)) {
      printError(error);
      return 1;
    }
    printError(`${error.message}\n\n${USAGE}`);
    return 2;
  }
}
