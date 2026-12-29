import type pg from "pg";
import type {
  AccountStore,
  CatalogTla,
  DirectoryStore,
  ScmAccount,
  User,
  WorkspaceRepo,
} from "@af/core";
import { transaction } from "./db";
import { catalogForUser } from "./repositories";
import { mapUser, type UserRow } from "./rows";

/** People, their sign-ins and tokens, and the teams and repositories each may use. */
export class PgAccounts implements DirectoryStore, AccountStore {
  constructor(protected readonly pool: pg.Pool) {}

  listCatalogForUser(userId: string): Promise<CatalogTla[]> {
    return catalogForUser(this.pool, userId);
  }

  async getUser(userId: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>("SELECT * FROM users WHERE id = $1", [userId]);
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      "SELECT * FROM users WHERE lower(email) = lower($1)",
      [email],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async upsertUser(input: {
    email: string;
    displayName: string;
    isAdmin: boolean;
    scmLogins: Record<string, string>;
  }): Promise<User> {
    const { rows } = await this.pool.query<UserRow>(
      `INSERT INTO users (email, display_name, is_admin, scm_logins) VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(email)) DO UPDATE
         SET display_name = EXCLUDED.display_name, is_admin = EXCLUDED.is_admin,
             scm_logins = EXCLUDED.scm_logins
       RETURNING *`,
      [input.email, input.displayName, input.isAdmin, JSON.stringify(input.scmLogins)],
    );
    return mapUser(rows[0]!);
  }

  async createApiToken(
    input: Parameters<DirectoryStore["createApiToken"]>[0],
  ): Promise<{ id: string }> {
    const { userId, name, tokenHash, signedIn } = input;
    // The column is named after the only sign-in there was. Revisions that still run read it.
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO api_tokens (user_id, name, token_hash, gitlab_session)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, name, tokenHash, signedIn ?? false],
    );
    return { id: rows[0]!.id };
  }

  async connectAnalyst(
    userId: string,
    tokenHash: string,
    analyst: { sealed: string; expiresAt: Date },
  ): Promise<boolean> {
    // Clear expired ciphertext after a successful connection. Skip other
    // logins being renewed or used concurrently instead of blocking them.
    const result = await this.pool.query(
      `WITH connected AS (
         UPDATE api_tokens SET analyst_grant=$3, analyst_expires_at=$4
         WHERE user_id=$1 AND token_hash=$2 AND gitlab_session AND revoked_at IS NULL
           AND $4::timestamptz > now()
         RETURNING id
       ), expired AS (
         UPDATE api_tokens SET analyst_grant=NULL, analyst_expires_at=NULL WHERE id IN (
           SELECT id FROM api_tokens
           WHERE analyst_expires_at <= now() AND id <> (SELECT id FROM connected)
           ORDER BY analyst_expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
         )
       )
       SELECT id FROM connected`,
      [userId, tokenHash, analyst.sealed, analyst.expiresAt],
    );
    return result.rowCount === 1;
  }

  async findUserByTokenHash(
    tokenHash: string,
  ): Promise<(User & { signedIn?: true; analystSessionId?: string }) | null> {
    const { rows } = await this.pool.query<
      UserRow & { gitlab_session: boolean; analyst_session_id: string | null }
    >(
      `WITH t AS (
         UPDATE api_tokens SET last_used_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL
         RETURNING user_id, gitlab_session, CASE WHEN analyst_expires_at > now() THEN id END AS analyst_session_id
       )
       SELECT u.*, t.gitlab_session, t.analyst_session_id FROM users u JOIN t ON t.user_id = u.id`,
      [tokenHash],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      ...mapUser(row),
      ...(row.gitlab_session && { signedIn: true }),
      ...(row.analyst_session_id && { analystSessionId: row.analyst_session_id }),
    };
  }

  async analystGrant(taskId: string, requesterId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ analyst_grant: string }>(
      `SELECT a.analyst_grant FROM tasks t
       JOIN api_tokens a ON a.id=t.analyst_session_id AND a.user_id=t.requester_id
       WHERE t.id=$1 AND t.requester_id=$2 AND t.options->>'workflow'='conversation'
         AND a.gitlab_session AND a.revoked_at IS NULL AND a.analyst_expires_at > now()`,
      [taskId, requesterId],
    );
    return rows[0]?.analyst_grant ?? null;
  }

  async revokeApiTokens(userId: string): Promise<number> {
    const result = await this.pool.query(
      "UPDATE api_tokens SET revoked_at=now(), analyst_grant=NULL, analyst_expires_at=NULL WHERE user_id=$1 AND revoked_at IS NULL",
      [userId],
    );
    return result.rowCount ?? 0;
  }

  async revokeApiToken(tokenHash: string): Promise<boolean> {
    const result = await this.pool.query(
      "UPDATE api_tokens SET revoked_at=now(), analyst_grant=NULL, analyst_expires_at=NULL WHERE token_hash=$1 AND revoked_at IS NULL",
      [tokenHash],
    );
    return (result.rowCount ?? 0) > 0;
  }

  // Accounts at a code host, and the workspace each one gives its owner

  async findScmAccount(provider: string, subject: string): Promise<ScmAccount | null> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      "SELECT * FROM scm_accounts WHERE provider = $1 AND subject = $2",
      [provider, subject],
    );
    return rows[0] ? mapScmAccount(rows[0]) : null;
  }

  async getScmAccountForUser(userId: string, provider: string): Promise<ScmAccount | null> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      "SELECT * FROM scm_accounts WHERE user_id = $1 AND provider = $2",
      [userId, provider],
    );
    return rows[0] ? mapScmAccount(rows[0]) : null;
  }

  async saveScmAccount(input: {
    userId: string;
    provider: string;
    subject: string;
    login: string;
    credentials: string | null;
  }): Promise<ScmAccount> {
    const { rows } = await this.pool.query<ScmAccountRow>(
      `INSERT INTO scm_accounts (provider, subject, user_id, login, credentials)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, subject) DO UPDATE
         SET login = EXCLUDED.login, credentials = EXCLUDED.credentials, updated_at = now()
       RETURNING *`,
      [input.provider, input.subject, input.userId, input.login, input.credentials],
    );
    return mapScmAccount(rows[0]!);
  }

  async connectScmAccount(
    input: Parameters<AccountStore["connectScmAccount"]>[0],
  ): Promise<boolean> {
    const { userId, provider, subject, login, credentials } = input;
    const taken = new Error("The account is linked to someone else.");
    const connected = transaction(this.pool, async (db) => {
      // Two connections of one person at once would each miss the other's account.
      await db.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      await db.query(
        "DELETE FROM scm_accounts WHERE user_id = $1 AND provider = $2 AND subject <> $3",
        [userId, provider, subject],
      );
      const { rowCount } = await db.query(
        `INSERT INTO scm_accounts (provider, subject, user_id, login, credentials)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (provider, subject) DO UPDATE
           SET login = EXCLUDED.login, credentials = EXCLUDED.credentials, updated_at = now()
           WHERE scm_accounts.user_id = EXCLUDED.user_id`,
        [provider, subject, userId, login, credentials],
      );
      // Rolls back, so they keep the account they had.
      if (rowCount !== 1) throw taken;
      return true;
    });
    return connected.catch((error: unknown) => {
      if (error === taken) return false;
      throw error;
    });
  }

  async disconnectScmAccount(userId: string, provider: string): Promise<void> {
    await this.pool.query("DELETE FROM scm_accounts WHERE user_id = $1 AND provider = $2", [
      userId,
      provider,
    ]);
  }

  async dropScmCredentials(
    input: Parameters<AccountStore["dropScmCredentials"]>[0],
  ): Promise<void> {
    await this.pool.query(
      `UPDATE scm_accounts SET credentials = NULL, updated_at = now()
       WHERE user_id = $1 AND provider = $2 AND credentials = $3`,
      [input.userId, input.provider, input.refused],
    );
  }

  async renewScmCredentials(
    input: Parameters<AccountStore["renewScmCredentials"]>[0],
  ): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE scm_accounts SET credentials = $4, updated_at = now()
       WHERE user_id = $1 AND provider = $2 AND credentials = $3`,
      [input.userId, input.provider, input.previous, input.credentials],
    );
    return rowCount === 1;
  }

  async findUserByScmLogin(provider: string, login: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      "SELECT * FROM users WHERE lower(scm_logins->>$1) = lower($2) ORDER BY created_at LIMIT 1",
      [provider, login],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async syncWorkspace(input: Parameters<AccountStore["syncWorkspace"]>[0]): Promise<void> {
    await transaction(this.pool, async (db) => {
      // Serialize the first claim of a shared workspace key across callers.
      await db.query(
        "SELECT pg_advisory_xact_lock(7214, hashtext($1)) WHERE NOT EXISTS (SELECT 1 FROM tlas WHERE key = $1)",
        [input.key],
      );
      // Keys are unique across TLAs. A login someone else held before a rename can
      // still be taken here; the user id keeps this one distinct.
      const taken = await db.query(
        "SELECT 1 FROM tlas WHERE key = $1 AND owner_user_id IS DISTINCT FROM $2",
        [input.key, input.userId],
      );
      const key = taken.rows.length > 0 ? `${input.key}-${input.userId.slice(0, 8)}` : input.key;
      const settings = JSON.stringify({ scmProvider: input.provider, submission: "members" });
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO tlas (key, name, description, settings, active, owner_user_id)
         VALUES ($1, $2, 'Repositories you connected', $3, true, $4)
         ON CONFLICT (owner_user_id, (settings->>'scmProvider')) WHERE owner_user_id IS NOT NULL DO UPDATE
           SET key = EXCLUDED.key, name = EXCLUDED.name, settings = EXCLUDED.settings,
               active = true
         RETURNING id`,
        [key, input.name, settings, input.userId],
      );
      const tlaId = rows[0]!.id;
      let repos = input.repos;
      if (typeof repos === "function") {
        const current = await db.query<WorkspaceRepo>(
          `SELECT name, slug, description, read_only AS "readOnly", COALESCE(default_branch, '') AS "defaultBranch"
           FROM repos WHERE tla_id = $1 AND active ORDER BY lower(name)`,
          [tlaId],
        );
        repos = repos(current.rows);
      }
      // A short name can move to a different project, even after a disconnect.
      // Free those names first. Never repurpose a repo ID held by an earlier task.
      await db.query(
        `UPDATE repos r SET name = r.slug
         FROM unnest($2::text[], $3::text[]) AS target(name, slug)
         WHERE r.tla_id = $1 AND lower(r.name) = lower(target.name)
           AND lower(r.slug) <> lower(target.slug)`,
        [tlaId, repos.map((r) => r.name), repos.map((r) => r.slug)],
      );
      for (const repo of repos) {
        // A repo is recognised by its slug, so a rename of its short name (a clash
        // that came or went) updates the row instead of adding a second one.
        const updated = await db.query(
          `UPDATE repos SET name = $3, description = $4, default_branch = $5,
                            scm_provider = $6, active = true, read_only = COALESCE($7, read_only)
           WHERE tla_id = $1 AND lower(slug) = lower($2)`,
          [
            tlaId,
            repo.slug,
            repo.name,
            repo.description,
            repo.defaultBranch,
            input.provider,
            repo.readOnly ?? null,
          ],
        );
        if ((updated.rowCount ?? 0) > 0) continue;
        await db.query(
          `INSERT INTO repos (tla_id, name, slug, scm_provider, description, default_branch, read_only)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            tlaId,
            repo.name,
            repo.slug,
            input.provider,
            repo.description,
            repo.defaultBranch,
            repo.readOnly ?? false,
          ],
        );
      }
      if (!input.append)
        await db.query(
          `UPDATE repos SET active = false
         WHERE tla_id = $1 AND active AND lower(slug) <> ALL($2::text[])`,
          [tlaId, repos.map((repo) => repo.slug.toLowerCase())],
        );
      await db.query(
        "UPDATE scm_accounts SET repos_synced_at = now() WHERE user_id = $1 AND provider = $2",
        [input.userId, input.provider],
      );
    });
  }

  async readOnlyInWorkspace(userId: string, provider: string, repoIds: string[]) {
    const { rows } = await this.pool.query<{ id: string; slug: string }>(
      `SELECT r.id, r.slug FROM repos r JOIN tlas t ON t.id = r.tla_id
       WHERE t.owner_user_id = $1 AND r.scm_provider = $2 AND r.id = ANY($3::uuid[])
         AND r.read_only AND r.active AND t.active`,
      [userId, provider, repoIds],
    );
    return rows;
  }

  async allowEditsInWorkspace(userId: string, provider: string, repoIds: string[]): Promise<void> {
    await this.pool.query(
      `UPDATE repos r SET read_only = false FROM tlas t
       WHERE t.id = r.tla_id AND t.owner_user_id = $1 AND r.scm_provider = $2
         AND r.id = ANY($3::uuid[])`,
      [userId, provider, repoIds],
    );
  }
}

interface ScmAccountRow {
  provider: string;
  subject: string;
  user_id: string;
  login: string;
  credentials: string | null;
}

function mapScmAccount(row: ScmAccountRow): ScmAccount {
  return {
    userId: row.user_id,
    provider: row.provider,
    subject: row.subject,
    login: row.login,
    credentials: row.credentials,
  };
}
