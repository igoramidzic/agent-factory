import type pg from "pg";

/**
 * One dedicated LISTEN connection shared by every subscriber of a store. If the
 * connection drops it reconnects with backoff; notifications sent while it was down
 * are lost, so `onReconnect` lets owners re-sync (queue consumers just poll once).
 */
export class ChannelListener {
  private client: pg.PoolClient | null = null;
  private connecting: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private attempt = 0;
  private readonly handlers = new Map<string, Set<(payload: string) => void>>();

  constructor(
    private readonly pool: pg.Pool,
    private readonly channels: readonly string[],
    private readonly onReconnect: () => void,
  ) {}

  /** Subscribes and makes sure the connection is up; rejects if the first connect fails. */
  async subscribe(channel: string, handler: (payload: string) => void): Promise<() => void> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
    }
    set.add(handler);
    const unsubscribe = () => {
      this.handlers.get(channel)?.delete(handler);
    };
    try {
      await this.ensureConnected();
    } catch (error) {
      unsubscribe();
      throw error;
    }
    return unsubscribe;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.handlers.clear();
    await this.connecting?.catch(() => undefined);
    const client = this.client;
    this.client = null;
    client?.release(true);
  }

  private ensureConnected(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("store is closed"));
    if (this.client) return Promise.resolve();
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connect(): Promise<void> {
    const client = await this.pool.connect();
    try {
      client.on("notification", (message) => {
        for (const handler of this.handlers.get(message.channel) ?? []) {
          try {
            handler(message.payload ?? "");
          } catch {
            // A faulty subscriber must not break delivery to the others.
          }
        }
      });
      const drop = () => this.dropped(client);
      client.on("error", drop);
      client.on("end", drop);
      for (const channel of this.channels) {
        await client.query(`LISTEN ${channel}`);
      }
    } catch (error) {
      client.release(true);
      throw error;
    }
    if (this.closed) {
      client.release(true);
      return;
    }
    this.client = client;
    this.attempt = 0;
  }

  private dropped(client: pg.PoolClient): void {
    if (this.client !== client) return;
    this.client = null;
    try {
      client.release(true);
    } catch {
      // already released
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.timer) return;
    const delay = Math.min(30_000, 250 * 2 ** this.attempt);
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensureConnected().then(
        () => this.onReconnect(),
        () => this.scheduleReconnect(),
      );
    }, delay);
    this.timer.unref();
  }
}
