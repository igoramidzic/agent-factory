import type pg from "pg";
import type { FactoryConfig, TlaSettings } from "@af/core";
import { type Db, transaction } from "./db";

export interface SyncResult {
  tlas: number;
  repos: number;
  users: number;
  warnings: string[];
}

/**
 * Makes the database reflect factory.yaml. Idempotent. Rows that disappeared from
 * the config are deactivated, never deleted, because tasks reference them.
 */
export async function syncCatalog(
  pool: pg.Pool,
  config: FactoryConfig,
  defaults: { scmProvider: string },
): Promise<SyncResult> {
  const warnings: string[] = [];
  return transaction(pool, async (db) => {
    const userIds = new Map<string, string>();
    for (const user of config.users) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (email, display_name, is_admin, scm_logins)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (lower(email)) DO UPDATE
           SET display_name = EXCLUDED.display_name,
               is_admin = EXCLUDED.is_admin,
               scm_logins = EXCLUDED.scm_logins
         RETURNING id`,
        [user.email, user.name, user.admin, JSON.stringify(user.scm)],
      );
      userIds.set(user.email.toLowerCase(), rows[0]!.id);
    }

    const tlaKeys: string[] = [];
    let repoCount = 0;
    for (const tla of config.tlas) {
      tlaKeys.push(tla.key);
      const settings: TlaSettings = {
        scmProvider: tla.scmProvider ?? defaults.scmProvider,
        submission: tla.submission,
        ...(tla.authorModel !== undefined && { authorModel: tla.authorModel }),
        ...(tla.sandboxImage !== undefined && { sandboxImage: tla.sandboxImage }),
      };
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO tlas (key, name, description, settings, active)
         VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (key) DO UPDATE
           SET name = EXCLUDED.name,
               description = EXCLUDED.description,
               settings = EXCLUDED.settings,
               active = true
         RETURNING id`,
        [tla.key, tla.name, tla.description, JSON.stringify(settings)],
      );
      const tlaId = rows[0]!.id;

      const memberIds: string[] = [];
      for (const email of tla.members) {
        const userId = userIds.get(email.toLowerCase()) ?? (await findUserId(db, email));
        if (userId) memberIds.push(userId);
        else warnings.push(`${tla.key}: member ${email} has no user; skipped`);
      }
      await db.query("DELETE FROM tla_members WHERE tla_id = $1", [tlaId]);
      if (memberIds.length > 0) {
        await db.query(
          `INSERT INTO tla_members (tla_id, user_id)
           SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
          [tlaId, memberIds],
        );
      }

      for (const repo of tla.repos) {
        repoCount += 1;
        await db.query(
          `INSERT INTO repos (tla_id, name, slug, scm_provider, description, aliases,
                              default_branch, setup, sandbox_image, read_only, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true)
           ON CONFLICT (tla_id, lower(name)) DO UPDATE
             SET name = EXCLUDED.name,
                 slug = EXCLUDED.slug,
                 scm_provider = EXCLUDED.scm_provider,
                 description = EXCLUDED.description,
                 aliases = EXCLUDED.aliases,
                 default_branch = EXCLUDED.default_branch,
                 setup = EXCLUDED.setup,
                 sandbox_image = EXCLUDED.sandbox_image,
                 read_only = EXCLUDED.read_only,
                 active = true`,
          [
            tlaId,
            repo.name,
            repo.slug,
            settings.scmProvider,
            repo.description,
            repo.aliases,
            repo.defaultBranch ?? null,
            repo.setup ? JSON.stringify(repo.setup) : null,
            repo.sandboxImage ?? null,
            repo.readOnly,
          ],
        );
      }
      await db.query(
        `UPDATE repos SET active = false
         WHERE tla_id = $1 AND active AND lower(name) <> ALL($2::text[])`,
        [tlaId, tla.repos.map((repo) => repo.name.toLowerCase())],
      );
    }

    // Workspaces (TLAs with an owner) are not the catalog file's to manage.
    await db.query(
      "UPDATE tlas SET active = false WHERE active AND owner_user_id IS NULL AND key <> ALL($1::text[])",
      [tlaKeys],
    );
    // Repos of a deactivated TLA are unreachable anyway; keep the flags consistent.
    await db.query(
      "UPDATE repos SET active = false WHERE active AND tla_id IN (SELECT id FROM tlas WHERE NOT active)",
    );
    return { tlas: config.tlas.length, repos: repoCount, users: config.users.length, warnings };
  });
}

async function findUserId(db: Db, email: string): Promise<string | undefined> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = lower($1)",
    [email],
  );
  return rows[0]?.id;
}
