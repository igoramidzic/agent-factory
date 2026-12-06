/**
 * A stand-in for the Fly Machines API. A "Machine" is a temp directory on this
 * host, and exec really runs the command it is given, so the helper script that
 * the adapter installs is exercised for real. No isolation, tests only.
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

interface FakeMachine {
  id: string;
  dir: string;
  state?: string;
  replacing?: boolean;
  config: {
    image: string;
    metadata?: Record<string, string>;
    files?: { guest_path: string; raw_value: string; mode?: number }[];
  };
  /** Guest path of an installed file to where it really is. */
  files: Map<string, string>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
  authorization: string | null;
}

export interface FakeFly {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  machines: Map<string, FakeMachine>;
  /**
   * Called before each request is served; return a Response to answer in its place.
   * May be async, to do something else before the request goes on.
   */
  intercept?: (request: RecordedRequest) => Response | undefined | Promise<Response | undefined>;
  /** Where a new Machine's workdir should be: the adapter's `workdir` option. */
  workdir: string;
  close(): Promise<void>;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function runLocal(
  argv: string[],
  stdin: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; exit_code: number }> {
  return new Promise((resolve, reject) => {
    const [program = "", ...args] = argv;
    const child = spawn(program, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        exit_code: code ?? 1,
      }),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin ?? "");
  });
}

export function createFakeFly(app: string): FakeFly {
  const root = mkdtempSync(path.join(tmpdir(), "af-fake-fly-"));
  const machines = new Map<string, FakeMachine>();
  const requests: RecordedRequest[] = [];
  const prefix = `/v1/apps/${app}/machines`;
  let counter = 0;

  const fake: FakeFly = {
    requests,
    machines,
    workdir: path.join(root, "workspace"),
    async close() {
      await rm(root, { recursive: true, force: true });
    },
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      const request: RecordedRequest = {
        method,
        path: url.pathname + url.search,
        body,
        authorization: new Headers(init?.headers).get("authorization"),
      };
      requests.push(request);
      const intercepted = await fake.intercept?.(request);
      if (intercepted) return intercepted;
      if (!url.pathname.startsWith(prefix)) return json(404, { error: "no such app" });
      const [id, action] = url.pathname.slice(prefix.length).split("/").filter(Boolean);

      if (!id && method === "POST") {
        const config = body?.config as FakeMachine["config"];
        const machine: FakeMachine = {
          id: `m${++counter}`,
          dir: path.join(root, `machine-${counter}`),
          state: "started",
          config,
          files: new Map(),
        };
        await mkdir(machine.dir, { recursive: true });
        for (const file of config.files ?? []) {
          const real = path.join(machine.dir, path.basename(file.guest_path));
          await writeFile(real, Buffer.from(file.raw_value, "base64"));
          await chmod(real, file.mode ?? 0o644);
          machine.files.set(file.guest_path, real);
        }
        machines.set(machine.id, machine);
        return json(200, { id: machine.id, state: "created", config });
      }
      if (!id && method === "GET") {
        const filters = [...url.searchParams].filter(([key]) => key.startsWith("metadata."));
        return json(
          200,
          [...machines.values()]
            .filter((machine) =>
              filters.every(
                ([key, value]) =>
                  machine.config.metadata?.[key.slice("metadata.".length)] === value,
              ),
            )
            .map(({ id: machineId, config, state }) => ({ id: machineId, config, state })),
        );
      }

      const machine = id ? machines.get(id) : undefined;
      if (!machine) return json(404, { error: "machine not found" });
      if (action === "lease") {
        return json(200, method === "POST" ? { data: { nonce: `nonce-${machine.id}` } } : {});
      }
      if (method === "DELETE") {
        machines.delete(machine.id);
        await rm(machine.dir, { recursive: true, force: true });
        return json(200, { ok: true });
      }
      if (action === "wait") return json(200, { ok: true });
      if (action === "start" && machine.replacing) {
        // As Fly does for a moment after a config update.
        machine.replacing = false;
        return json(412, { error: "failed_precondition: machine getting replaced" });
      }
      if (action === "start" || action === "stop") {
        machine.state = action === "start" ? "started" : "stopped";
        return json(200, { ok: true });
      }
      if (!action && method === "POST") {
        machine.config = { ...machine.config, ...(body?.config as FakeMachine["config"]) };
        machine.replacing = true;
        return json(200, { id: machine.id, config: machine.config });
      }
      if (action === "exec" && method === "POST") {
        const argv = (body?.command as string[]).map((arg) => machine.files.get(arg) ?? arg);
        // A clean environment, as a Machine has: nothing of this process leaks in.
        const result = await runLocal(argv, body?.stdin as string | undefined, {
          PATH: process.env.PATH,
          HOME: machine.dir,
          AF_SANDBOX_JOBS: path.join(machine.dir, "jobs"),
        });
        return json(200, { ...result, exit_signal: 0 });
      }
      return json(404, { error: "unknown route" });
    },
  };
  return fake;
}
