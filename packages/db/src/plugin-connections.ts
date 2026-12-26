import type pg from "pg";
import { transaction } from "./db";

/** One encrypted connection per person and plugin, shared across API replicas. */
export class PgPluginConnections {
  constructor(
    private readonly pool: pg.Pool,
    private readonly plugin: string,
  ) {}

  // Local consent needs only a generation ID. No OAuth state or token is issued.
  async connectLocal(userId: string) {
    await this.pool.query(
      `INSERT INTO plugin_connections(user_id,plugin,sealed) VALUES ($1,$2,'demo:'||gen_random_uuid()::text)
       ON CONFLICT (user_id,plugin) DO UPDATE SET sealed=excluded.sealed`,
      [userId, this.plugin],
    );
  }

  async begin(userId: string, stateHash: string) {
    await this.pool.query(
      `INSERT INTO plugin_connections(user_id,plugin,state_hash,state_expires_at)
         VALUES ($1,$2,$3,now()+interval '10 minutes')
       ON CONFLICT (user_id,plugin) DO UPDATE
         SET state_hash=excluded.state_hash,state_expires_at=excluded.state_expires_at`,
      [userId, this.plugin, stateHash],
    );
  }

  // Consume the browser state before exchanging the code. A concurrent disconnect
  // or a new authorization attempt invalidates the in-flight exchange as well.
  async claim(stateHash: string, exchange: string) {
    const { rows } = await this.pool.query<{ user_id: string }>(
      `UPDATE plugin_connections SET state_hash=$3
       WHERE plugin=$1 AND state_hash=$2 AND state_expires_at>now() RETURNING user_id`,
      [this.plugin, stateHash, exchange],
    );
    return rows[0]?.user_id;
  }

  async finish(userId: string, exchange: string, sealed: string) {
    const { rowCount } = await this.pool.query(
      `UPDATE plugin_connections SET sealed=$4,state_hash=NULL,state_expires_at=NULL
       WHERE user_id=$1 AND plugin=$2 AND state_hash=$3 AND state_expires_at>now()`,
      [userId, this.plugin, exchange, sealed],
    );
    return rowCount === 1;
  }

  async read(userId: string) {
    const { rows } = await this.pool.query<{ sealed: string | null }>(
      "SELECT sealed FROM plugin_connections WHERE user_id=$1 AND plugin=$2",
      [userId, this.plugin],
    );
    return rows[0]?.sealed ?? null;
  }

  // Only refreshes take the lock. A rotating refresh token must never be
  // exchanged twice, even when two chats request access on different replicas.
  async refresh(userId: string, previous: string, rotate: () => Promise<string | null>) {
    return transaction(this.pool, async (db) => {
      const keys = [userId, this.plugin];
      const { rows } = await db.query<{ sealed: string | null }>(
        "SELECT sealed FROM plugin_connections WHERE user_id=$1 AND plugin=$2 FOR UPDATE",
        keys,
      );
      const sealed = rows[0]?.sealed ?? null;
      if (sealed !== previous) return sealed;
      const next = await rotate();
      await db.query("UPDATE plugin_connections SET sealed=$3 WHERE user_id=$1 AND plugin=$2", [
        ...keys,
        next,
      ]);
      return next;
    });
  }

  async disconnect(userId: string) {
    await this.pool.query("DELETE FROM plugin_connections WHERE user_id=$1 AND plugin=$2", [
      userId,
      this.plugin,
    ]);
  }
}
