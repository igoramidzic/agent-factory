/** A stand-in for Braintrust that keeps what it is sent, merged as Braintrust does it. */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { setTracer } from "@af/core";
import { Braintrust, type Row } from "./braintrust";
import { createTracer } from "./tracer";

export type StoredRow = Row & { metadata: NonNullable<Row["metadata"]> };

export interface FakeBraintrust {
  url: string;
  /** Every request, those that it refused included. */
  requests: { path: string; key: string; body: Record<string, unknown> }[];
  /** Set to have it answer with something else than success. Null: it does not answer at all. */
  refuse:
    ((path: string) => { status: number; retryAfter?: number } | null | undefined) | undefined;
  /** The rows of the project's logs, or of the experiment with this name. */
  rows(experiment?: string): StoredRow[];
  /** The names of the experiments. */
  experiments(): string[];
  close(): Promise<void>;
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function merge(into: Plain, from: Plain): Plain {
  for (const [name, value] of Object.entries(from)) {
    const before = into[name];
    into[name] = isPlain(before) && isPlain(value) ? merge(before, value) : value;
  }
  return into;
}

export async function fakeBraintrust(): Promise<FakeBraintrust> {
  const places = new Map<string, Map<string, Plain>>([["project_logs/logs", new Map()]]);
  const fake: Omit<FakeBraintrust, "url" | "close"> = {
    requests: [],
    refuse: undefined,
    rows: (experiment) =>
      [
        ...(places
          .get(experiment === undefined ? "project_logs/logs" : "experiment/" + experiment)
          ?.values() ?? []),
      ] as unknown as StoredRow[],
    experiments: () =>
      [...places.keys()].flatMap((name) =>
        name.startsWith("experiment/") ? [name.slice("experiment/".length)] : [],
      ),
  };
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => (text += part));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^\/v1\//, "");
      const body = JSON.parse(text) as Plain;
      fake.requests.push({ path, key: request.headers.authorization ?? "", body });
      const refused = fake.refuse?.(path);
      if (refused === null) return;
      const answer = (status: number, content: object, headers: Record<string, string> = {}) =>
        void response
          .writeHead(status, { "content-type": "application/json", ...headers })
          .end(JSON.stringify(content));
      if (refused) {
        const { status, retryAfter } = refused;
        const headers = retryAfter ? { "retry-after": String(retryAfter) } : undefined;
        return answer(status, { error: "It repeats " + text }, headers);
      }
      if (path === "project") return answer(200, { id: "logs" });
      if (path === "experiment") {
        const id = encodeURIComponent(String(body["name"]));
        const name = "experiment/" + String(body["name"]);
        if (!places.has(name)) places.set(name, new Map());
        return answer(200, { id });
      }
      const rows = places.get(decodeURIComponent(path.replace(/\/insert$/, "")));
      if (!rows) return answer(404, {});
      const events = body["events"] as Plain[];
      for (const { _is_merge, ...event } of events) {
        const id = String(event["id"]);
        rows.set(id, _is_merge ? merge(rows.get(id) ?? {}, event) : event);
      }
      answer(200, { row_ids: events.map(({ id }) => id) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(fake, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}

/** Has this process record in a stand-in of its own, until it is closed. */
export async function recordTraces(service: string, content = false) {
  const fake = await fakeBraintrust();
  const account = { url: fake.url, key: "key", project: "factory" };
  const broken = (error: unknown) => {
    throw error;
  };
  const braintrust = new Braintrust(account, () => undefined);
  const put = braintrust.put.bind(braintrust);
  setTracer(createTracer({ put, content, service, broken }));
  return {
    ...fake,
    /** What was recorded under a name, once the work that runs has ended or for two seconds. */
    async named(name: string, experiment?: string): Promise<StoredRow[]> {
      for (const until = Date.now() + 2000; ; await sleep(20)) {
        await braintrust.flush();
        const rows = fake.rows(experiment);
        const runs = rows.some(({ metrics }) => metrics?.["start"] && !metrics["end"]);
        if (runs && Date.now() < until) continue;
        return rows.filter(({ span_attributes }) => span_attributes.name === name);
      }
    },
    async close() {
      setTracer(null);
      await braintrust.close(1000);
      await fake.close();
    },
  };
}
