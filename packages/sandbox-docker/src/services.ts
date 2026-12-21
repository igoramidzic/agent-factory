import { randomUUID } from "node:crypto";
import type { TestService } from "@af/core";
import { privateNetworkArgs } from "./prepared";
import type { RunOptions, RunResult } from "./process";

export const SERVICE_PARENT = "agent-factory.service-parent";
type Cli = (args: string[], options?: RunOptions) => Promise<RunResult>;

/** Only fixed client settings selected here can become environment names. */
function clientSettings(settings: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(settings).flatMap(([name, value]) => [
      [name, value],
      ["TEST_" + name, value],
    ]),
  );
}

const host = "127.0.0.1";
const tmpfs = ":rw,nosuid,nodev,noexec,mode=1777,size=";

function postgres() {
  const password = randomUUID();
  const url = `postgres://af:${password}@${host}:5432/postgres`;
  const connection =
    "Host=" + host + ";Port=5432;Database=postgres;Username=af;Password=" + password;
  const settings = {
    URL: url,
    HOST: host,
    PORT: "5432",
    DB: "postgres",
    USER: "af",
    PASSWORD: password,
  };
  return {
    env: {
      ...clientSettings({
        DATABASE_URL: url,
        ...Object.fromEntries(
          Object.entries(settings).flatMap(([name, value]) => [
            ["POSTGRES_" + name, value],
            ["POSTGRESQL_" + name, value],
          ]),
        ),
        PGHOST: host,
        PGPORT: "5432",
        PGDATABASE: "postgres",
        PGUSER: "af",
        PGPASSWORD: password,
      }),
      ConnectionStrings__DefaultConnection: connection,
      ConnectionStrings__Postgres: connection,
      ConnectionStrings__PostgreSQL: connection,
    },
    password,
    args: [
      "--user",
      "postgres",
      "--memory",
      "512m",
      "--tmpfs",
      "/var/lib/postgresql/data" + tmpfs + "256m",
      "--tmpfs",
      "/var/run/postgresql" + tmpfs + "16m",
      "--env",
      "PGDATA=/var/lib/postgresql/data/pgdata",
      "--env",
      "POSTGRES_DB=postgres",
      "--env",
      "POSTGRES_USER=af",
      "--env",
      "POSTGRES_PASSWORD",
      "docker.io/library/postgres:17",
      "postgres",
      "-c",
      "listen_addresses=127.0.0.1",
      "-c",
      "shared_buffers=32MB",
    ],
    // TCP excludes the temporary Unix-socket server used by initdb.
    probe:
      'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -h 127.0.0.1 -U af -d postgres -Atc "SELECT 1"',
    expected: "1",
  };
}

function redis() {
  const url = `redis://${host}:6379/0`;
  return {
    env: {
      ...clientSettings({
        REDIS_URL: url,
        REDIS_HOST: host,
        REDIS_PORT: "6379",
        REDIS_CONNECTION_STRING: host + ":6379",
      }),
      ConnectionStrings__Redis: `${host}:6379`,
    },
    args: [
      "--user",
      "redis",
      "--memory",
      "192m",
      "--tmpfs",
      "/data" + tmpfs + "64m",
      "docker.io/library/redis:7-alpine",
      "redis-server",
      "--bind",
      host,
      "--save",
      "",
      "--appendonly",
      "no",
      "--maxmemory",
      "96mb",
    ],
    probe: "redis-cli -h 127.0.0.1 ping",
    expected: "PONG",
  };
}

/** One group for one live network-none sandbox. The service has its own
 * filesystem, PID namespace and bounded memory. Only loopback is shared. */
export function testServices(
  cli: Cli,
  remove: (name: string) => Promise<void>,
  runtime: string,
  parent: string,
  labels: string[],
) {
  const children: string[] = [];
  const stop = new AbortController();
  let starting: Promise<Record<string, string>> | undefined;
  let closing: Promise<void> | undefined;

  async function launch(services: readonly TestService[], signal: AbortSignal) {
    const env: Record<string, string> = {};
    for (const service of new Set(services)) {
      signal.throwIfAborted();
      if (service !== "postgres" && service !== "redis") throw Error("Unsupported test service");
      const config = service === "postgres" ? postgres() : redis();
      const name = parent + "-" + service;
      // Track the name before running: a CLI interruption can race creation.
      children.push(name);
      const started = await cli(
        [
          "run",
          "-d",
          "--name",
          name,
          "--network",
          "container:" + parent,
          ...privateNetworkArgs(runtime),
          ...labels,
          "--label",
          SERVICE_PARENT + "=" + parent,
          "--read-only",
          "--tmpfs",
          "/tmp" + tmpfs + "16m",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--cpus",
          "1",
          "--pids-limit",
          "128",
          ...config.args,
        ],
        {
          signal,
          timeoutMs: 120000,
          maxOutputBytes: 4096,
          env: "password" in config ? { POSTGRES_PASSWORD: config.password } : {},
        },
      );
      signal.throwIfAborted();
      if (started.exitCode !== 0) throw Error("Could not start " + service);
      const ready = await cli(
        [
          "exec",
          name,
          "sh",
          "-c",
          `until [ "$(${config.probe} 2>/dev/null)" = "${config.expected}" ]; do sleep 0.2; done`,
        ],
        { signal, timeoutMs: 30000, maxOutputBytes: 4096 },
      );
      signal.throwIfAborted();
      if (ready.exitCode !== 0) throw Error(service + " did not become ready");
      Object.assign(env, config.env);
    }
    return env;
  }

  async function cleanup() {
    stop.abort();
    await starting?.catch(() => undefined);
    const results = await Promise.allSettled(children.map(remove));
    if (results.some((r) => r.status === "rejected")) throw Error("Could not remove test services");
  }
  const close = () => (closing ??= cleanup());
  return {
    close,
    startServices: async (services: readonly TestService[], signal: AbortSignal) => {
      if (starting || closing) throw Error("Test services require a fresh private sandbox");
      starting = launch(services, AbortSignal.any([signal, stop.signal]));
      try {
        return await starting;
      } catch (error) {
        await close();
        throw error;
      }
    },
  };
}
