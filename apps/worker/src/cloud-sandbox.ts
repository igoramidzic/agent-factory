import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { Env, ExecOptions, Sandbox, SandboxProvider } from "@af/core";
import { run, type RunOptions, type RunResult } from "@af/sandbox-docker";
import { preparedArchives, type PreparedArchives } from "./prepared-archives";

type CLI = (args: string[], opts: RunOptions) => Promise<RunResult>;
const call: CLI = (args, opts) =>
  run((cmd, argv, env) => spawn(cmd, argv, { env }), "sandbox", args, opts);
const workspace = "/workspace";
const idle = ["--", "/bin/sleep", "infinity"];
const offline = [
  "COREPACK_ENABLE_NETWORK=0",
  "PNPM_CONFIG_PM_ON_FAIL=error",
  "npm_config_manage_package_manager_versions=false",
  "PNPM_CONFIG_OFFLINE=true",
  "PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false",
  "npm_config_verify_deps_before_run=false",
];
const fresh = () => "af-" + randomUUID();

/** Operator configuration binds each allowed image digest to a deployed launcher
 * template. No rootfs fallback, host mounts, inherited variables or egress. */
export function cloudSandboxProvider(
  env: Env,
  cli: CLI = call,
  archives?: PreparedArchives,
): SandboxProvider {
  const allowed = new Set(
    [
      env.AF_SANDBOX_IMAGE,
      env.AF_ENVIRONMENT_NODE_IMAGE,
      env.AF_ENVIRONMENT_PYTHON_IMAGE,
      env.AF_ENVIRONMENT_DOTNET_IMAGE,
      env.AF_ENVIRONMENT_UNIVERSAL_IMAGE,
    ].filter(Boolean),
  );
  const templates = new Map<string, string>();
  for (const image of allowed) {
    const name = image?.match(/^([a-z][a-z0-9-]{0,61}[a-z0-9])@sha256:[a-f0-9]{64}$/)?.[1];
    if (!name || !image || [...templates.values()].includes(name))
      throw Error("Set each Cloud Run sandbox image to a unique template@sha256:digest.");
    templates.set(image, name);
  }
  if (env.AF_SANDBOX_ENV || env.AF_SANDBOX_VOLUMES || env.AF_SANDBOX_FILES)
    throw Error("Cloud Run sandbox templates cannot inherit worker settings or mounts.");
  const cache =
    archives ??
    (env.AF_PREPARED_CACHE_BUCKET && env.AF_PREPARED_CACHE_HOURS
      ? preparedArchives(
          env.AF_PREPARED_CACHE_BUCKET,
          env.AF_DB_SCHEMA ?? "public",
          env.AF_PREPARED_CACHE_HOURS * 3600000,
        )
      : undefined);
  const seeds = new Map<string, { file: string; image: string }>();
  const scratch = () => mkdtemp(join(tmpdir(), "af-prepared-"));
  async function remove(id: string) {
    const r = await cli(["delete", "--force", id], { timeoutMs: 10000 });
    if (
      r.exitCode !== 0 &&
      !(r.exitCode === 1 && /not found|does not exist|no such/i.test(r.stderr.toString()))
    )
      throw Error("Cloud Run sandbox cleanup failed");
  }
  function sandbox(id: string, image: string, signal?: AbortSignal, restored?: string): Sandbox {
    let live = !restored;
    let directory = restored;
    if (directory) seeds.set(id, { file: join(directory, "seed.tar"), image });
    async function destroy() {
      seeds.delete(id);
      if (directory) await rm(directory, { recursive: true, force: true });
      if (live) {
        await remove(id);
        live = false;
      }
    }
    async function exec(
      cmd: string[],
      options: ExecOptions = {},
      maxOutputBytes = 4 * 1024 * 1024,
    ) {
      if (!live) throw Error("Workspace closed");
      const vars = Object.entries(options.env ?? {}).map(([k, v]) => {
        if (
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ||
          /TOKEN|SECRET|PASSWORD|CREDENTIAL|GIT_CONFIG|KEY/i.test(k)
        )
          throw Error("Invalid sandbox variable");
        return k + "=" + v;
      });
      const args = [
        "exec",
        "--workdir=" + posix.resolve(workspace, options.cwd ?? "."),
        ...[...vars, ...offline].map((v) => "--env=" + v),
        ...(options.stdin === undefined ? ["--stdin=false"] : []),
        id,
        "--",
        ...cmd,
      ];
      const { stdin, timeoutMs = 120000, onOutput } = options;
      return cli(args, {
        stdin,
        timeoutMs,
        onOutput,
        maxOutputBytes,
        signal: options.signal ?? signal,
        onInterrupt: async () => {
          await remove(id);
          live = false;
        },
      });
    }
    return {
      id,
      workdir: workspace,
      destroy,
      async exec(command, opts) {
        const r = await exec(["/bin/bash", "-lc", command], opts);
        return {
          exitCode: r.exitCode,
          timedOut: r.timedOut,
          stdout: r.stdout.toString(),
          stderr: r.stderr.toString(),
        };
      },
      async readFile(path) {
        const max = 32 * 1024 * 1024;
        const r = await exec(["cat", "--", posix.resolve(workspace, path)], {}, max + 1);
        if (r.exitCode !== 0 || r.stdout.length > max) throw Error("Cannot read sandbox file");
        return r.stdout;
      },
      async writeFile(path, stdin) {
        const r = await exec(
          [
            "/bin/sh",
            "-c",
            'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"',
            "write",
            posix.resolve(workspace, path),
          ],
          { stdin },
        );
        if (r.exitCode !== 0) throw Error("Cannot write sandbox file");
      },
      async freeze() {
        if (!live || directory) throw Error("Invalid preparation");
        directory = await scratch();
        const file = join(directory, "seed.tar");
        const result = await cli(["tar", "--file=" + file, id], { timeoutMs: 120000, signal });
        if (result.exitCode !== 0) throw Error("Cannot snapshot Cloud Run sandbox");
        await remove(id);
        live = false;
        seeds.set(id, { file, image });
      },
      async retainPrepared(key) {
        const seed = seeds.get(id);
        if (!seed || !cache) return false;
        if (!restored) await cache.write(key, seed.file, signal);
        await destroy();
        return true;
      },
    };
  }
  return {
    id: "cloud-run",
    async cleanup() {
      return 0;
    }, // Instance-scoped. The platform also tears down on job exit.
    async restorePrepared(key, image, signal) {
      if (!cache || !templates.has(image)) return;
      const dir = await scratch();
      try {
        if (await cache.read(key, join(dir, "seed.tar"), signal))
          return sandbox(fresh(), image, signal, dir);
      } catch {
        /* miss */
      }
      await rm(dir, { recursive: true, force: true });
      return;
    },
    async create({ image = env.AF_SANDBOX_IMAGE, privateWorkspace, signal }) {
      const template = templates.get(image);
      if (!template) throw Error("No approved sandbox template for this image");
      const id = fresh();
      const seed =
        typeof privateWorkspace === "object" ? seeds.get(privateWorkspace.seed) : undefined;
      if (typeof privateWorkspace === "object" && seed?.image !== image)
        throw Error("Invalid preparation");
      const args = [
        "run",
        "--detach",
        "--template=" + template,
        "--workdir=" + workspace,
        ...(seed ? ["--import-tar=" + seed.file] : []),
        id,
        ...idle,
      ];
      try {
        const result = await cli(args, { timeoutMs: 120000, signal });
        if (result.exitCode !== 0) throw Error("Cloud Run sandbox startup failed");
        return sandbox(id, image, signal);
      } catch (error) {
        await remove(id).catch(() => undefined);
        throw error;
      }
    },
  };
}
