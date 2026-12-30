/**
 * Sends rows to Braintrust, a batch at a time and one after another.
 *
 * Every row is merged into what Braintrust has under its ID. So it does not matter which process
 * writes first, and a row that is sent twice does no harm. What cannot be delivered is dropped after
 * a few tries, and there is a limit to what waits: a service must not run out of memory over this.
 *
 * The calls are the ones of the public API: https://www.braintrust.dev/docs/api-reference
 */

import { setTimeout as sleep } from "node:timers/promises";

export interface Row {
  id: string;
  span_id: string;
  root_span_id: string;
  span_parents?: string[];
  created?: string;
  span_attributes: { name: string; type?: string };
  input?: unknown;
  output?: unknown;
  expected?: unknown;
  error?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  metrics?: Record<string, number>;
  scores?: Record<string, number | null>;
}

export interface Account {
  url: string;
  key: string;
  project: string;
  /** Only needed for a key that belongs to several organizations. */
  organization?: string | undefined;
}

/** Told what happened, and never what a server said: it can repeat what it was sent. */
export type Log = (
  level: "info" | "warn",
  fields: Record<string, unknown>,
  message: string,
) => void;

/** Gathers what comes close together, such as the start and the end of short work. */
const GATHER_MS = 1000;
/** Characters and rows of one request. Braintrust takes 6 MB. */
const BATCH = { size: 2_000_000, rows: 500 };
/** Characters that may wait. */
const WAITING = 32_000_000;
const TRIES = 4;
const REQUEST_MS = 30_000;
/** How long to leave an account alone that does not let us in. */
const REFUSED_MS = 5 * 60_000;
/** How often to say that something was lost. */
const SAY_MS = 10 * 60_000;

/** What came back in place of an answer. */
class Failure extends Error {
  constructor(
    /** Undefined: nothing did. */
    readonly status?: number,
    readonly seconds = 0,
  ) {
    super(status ? `Braintrust answered with ${status}.` : "Braintrust did not answer.");
  }
  get refused() {
    return this.status === 401 || this.status === 403;
  }
  get passes() {
    return !this.status || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

/** `null` is for the logs of the project, and a name for an experiment in it. */
export type Place = string | null;

export type Plain = Record<string, unknown>;
export const isPlain = (value: unknown): value is Plain =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** As Braintrust does it, so that a span whose start still waits goes out as one row. */
function merged(row: Row, later: Row): Row {
  const both: Plain = { ...row };
  for (const [name, value] of Object.entries(later)) {
    const before = both[name];
    both[name] = isPlain(before) && isPlain(value) ? { ...before, ...value } : value;
  }
  return both as unknown as Row;
}

export class Braintrust {
  private readonly waiting = new Map<Place, Map<string, { row: Row; size: number }>>();
  private size = 0;
  private lost = 0;
  private said = 0;
  private refusedUntil = 0;
  private timer: NodeJS.Timeout | undefined;
  private sending: Promise<void> | undefined;
  private readonly late = new AbortController();
  /** The IDs of the project and of its experiments, once they are known. */
  private readonly ids = new Map<Place, string>();

  constructor(
    private readonly account: Account,
    private readonly log: Log,
  ) {}

  /** Tells the operator whether the settings work. */
  async check(): Promise<void> {
    try {
      await this.idOf(null);
      this.log("info", { project: this.account.project }, "Recording traces in Braintrust");
    } catch (error) {
      this.say(error);
    }
  }

  put(place: Place, row: Row): void {
    const size = JSON.stringify(row).length;
    if (this.late.signal.aborted || this.isRefused()) return void this.lost++;
    if (this.size + size > WAITING) {
      this.lost++;
      return this.say(new Failure());
    }
    const rows = this.waiting.get(place) ?? new Map<string, { row: Row; size: number }>();
    this.waiting.set(place, rows);
    const before = rows.get(row.id);
    rows.set(row.id, {
      row: before ? merged(before.row, row) : row,
      size: size + (before?.size ?? 0),
    });
    this.size += size;
    this.sendSoon();
  }

  /** Sends what waits now. */
  async flush(): Promise<void> {
    while (this.waiting.size || this.sending) await this.send();
  }

  /** Sends what waits, and gives up on the rest after this time. */
  async close(ms: number): Promise<void> {
    const giveUp = setTimeout(() => this.late.abort(), ms);
    await this.flush();
    clearTimeout(giveUp);
    clearTimeout(this.timer);
    this.late.abort();
  }

  private isRefused(): boolean {
    return Date.now() < this.refusedUntil;
  }

  private sendSoon(): void {
    if (this.sending || !this.waiting.size) return;
    this.timer ??= setTimeout(() => void this.send(), GATHER_MS).unref();
  }

  private send(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    return (this.sending ??= this.sendAll().finally(() => {
      this.sending = undefined;
      // One can have come in after the last look.
      this.sendSoon();
    }));
  }

  private async sendAll(): Promise<void> {
    for (;;) {
      const batch = this.take();
      if (!batch) return;
      // What came in before the refusal waits here.
      if (this.isRefused()) this.lost += batch[1].length;
      else await this.deliver(...batch);
    }
  }

  private take(): [Place, Row[]] | undefined {
    for (const [place, rows] of this.waiting) {
      const batch: Row[] = [];
      let size = 0;
      for (const [id, entry] of rows) {
        if (batch.length && (size + entry.size > BATCH.size || batch.length >= BATCH.rows)) break;
        batch.push(entry.row);
        size += entry.size;
        rows.delete(id);
      }
      this.size -= size;
      if (!rows.size) this.waiting.delete(place);
      if (batch.length) return [place, batch];
    }
    return undefined;
  }

  private async deliver(place: Place, rows: Row[]): Promise<void> {
    for (let tries = 1; ; tries++) {
      try {
        const id = await this.idOf(place);
        const path = place === null ? `project_logs/${id}` : `experiment/${id}`;
        await this.call(`${path}/insert`, {
          events: rows.map((row) => ({ ...row, _is_merge: true })),
        });
        return;
      } catch (error) {
        const failure = error instanceof Failure ? error : new Failure();
        if (failure.refused) this.refusedUntil = Date.now() + REFUSED_MS;
        if (!failure.passes || tries >= TRIES || this.late.signal.aborted) {
          this.lost += rows.length;
          return this.say(failure);
        }
        const seconds = Math.min(30, Math.max(failure.seconds, 2 ** (tries - 1)));
        await sleep(seconds * 1000, undefined, { signal: this.late.signal, ref: false }).catch(
          () => undefined,
        );
      }
    }
  }

  private async idOf(place: Place): Promise<string> {
    const known = this.ids.get(place);
    if (known) return known;
    const { project, organization } = this.account;
    // Both give what has this name already, or make it.
    const { id } =
      place === null
        ? await this.call("project", {
            name: project,
            ...(organization && { org_name: organization }),
          })
        : await this.call("experiment", { project_id: await this.idOf(null), name: place });
    if (typeof id !== "string") throw new Failure(502);
    this.ids.set(place, id);
    return id;
  }

  private async call(path: string, body: object): Promise<Record<string, unknown>> {
    const { url, key } = this.account;
    let response: Response;
    let answer: unknown;
    try {
      response = await fetch(`${url.replace(/\/+$/, "")}/v1/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        // Another address than the configured one gets nothing.
        redirect: "error",
        signal: AbortSignal.any([this.late.signal, AbortSignal.timeout(REQUEST_MS)]),
      });
      answer = await response.json().catch(() => undefined);
    } catch {
      throw new Failure();
    }
    if (!response.ok)
      throw new Failure(response.status, Number(response.headers.get("retry-after")) || 0);
    return isPlain(answer) ? answer : {};
  }

  private say(error: unknown): void {
    const now = Date.now();
    if (this.said && now - this.said < SAY_MS) return;
    this.said = now;
    const { lost } = this;
    this.lost = 0;
    const failure = error instanceof Failure ? error : new Failure();
    const why = failure.refused
      ? "Braintrust refuses the key, so no traces are recorded. Check BRAINTRUST_API_KEY"
      : "Could not record traces in Braintrust";
    this.log("warn", { ...(failure.status && { status: failure.status }), lost }, why);
  }
}
