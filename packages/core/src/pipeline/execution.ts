import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { sensitive } from "../agent/repository";
import { commandSchema, commitShaSchema, type ExecutionResult } from "../api-contract";
import type { ExecutionClaim, ExecutionUpdate } from "../ports/execution";
import { PRIVATE_LABEL, TASK_LABEL, type Sandbox, type SandboxProvider } from "../ports/sandbox";
import type { ScmProvider } from "../ports/scm";
import { planVerification, runSetup } from "./verify";
import { shellQuote } from "./shell";

type Send = (update: ExecutionUpdate) => Promise<void>;
const now = () => Date.now();
const elapsed = (at: number) => Math.max(0, now() - at);

/** Only a stopped preparation container is retained. Command containers never
 * become cache entries. A lost seed costs a new checkout, never a retry. */
export class PreparedWorkspaces {
  private readonly seeds = new Map<string, { box: Sandbox; timer: NodeJS.Timeout }>();
  constructor(
    private readonly max: number,
    private readonly idleMs: number,
  ) {}
  take(key: string) {
    const entry = this.seeds.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.seeds.delete(key);
    return entry.box;
  }
  async put(key: string, box: Sandbox) {
    if (!this.max || !this.idleMs) return box.destroy();
    await this.take(key)?.destroy();
    while (this.seeds.size >= this.max) await this.take(this.seeds.keys().next().value!)!.destroy();
    const timer = setTimeout(
      () =>
        void this.take(key)
          ?.destroy()
          .catch(() => undefined),
      this.idleMs,
    );
    this.seeds.set(key, { box, timer: timer.unref() });
  }
  async close() {
    await Promise.all([...this.seeds.keys()].map((k) => this.take(k)!.destroy()));
  }
}

function safe(line: string) {
  const text = stripVTControlCharacters(line).replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === "\t" ? c : "",
  );
  return sensitive.test(text) ||
    /(?:password|secret|token|api[_-]?key)\s*[:=]\s*\S+|^(?:Error: )?(?:crun|runc|podman|docker|OCI runtime)/i.test(
      text,
    )
    ? "[redacted]"
    : text;
}

/** Recheck the untrusted runner boundary before persisting any output. */
export function sanitizeExecutionText(text: string) {
  return text.split("\n").map(safe).join("\n").slice(0, text.length);
}

type Stream = "stdout" | "stderr";
// Redact complete lines, even if a multibyte character or a credential
// straddles CLI chunks. Drop oversized lines as a unit.
export function commandLog(send: Send, summary: ExecutionResult, started: number) {
  const buffers = { stdout: "", stderr: "" };
  const decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
  const oversized = { stdout: false, stderr: false };
  const failures = { stdout: "", stderr: "" };
  const shortened = { stdout: false, stderr: false };
  const pending = { stdout: "", stderr: "" };
  let count = 0,
    chain = Promise.resolve();
  const flush = () => {
    for (const stream of ["stdout", "stderr"] as const) {
      const text = pending[stream];
      pending[stream] = "";
      if (!text) continue;
      if (count >= 32) {
        summary.truncated = true;
        continue;
      }
      const batch = ++count;
      chain = chain.then(() => send({ phase: "output", stream, text, batch }));
      void chain.catch(() => undefined);
    }
  };
  const timer = setInterval(flush, 180);
  function line(stream: Stream) {
    const text = oversized[stream] ? "[long line omitted]\n" : safe(buffers[stream]) + "\n";
    if (oversized[stream]) summary.truncated = true;
    buffers[stream] = "";
    oversized[stream] = false;
    if (pending[stream].length + text.length > 4096) flush();
    pending[stream] += text;
    if (
      /\b(fail(?:ed|ure)?|error|assertionerror|expected|received|actual|not ok)\b|[✖×]/i.test(
        text,
      ) &&
      failures[stream].length < 1800
    )
      failures[stream] += text.slice(0, 600);
    summary[stream] += text;
    if (summary[stream].length > 8192) {
      summary.truncated = shortened[stream] = true;
      summary[stream] = summary[stream].slice(0, 1000) + summary[stream].slice(-4600);
    }
  }
  return {
    push(stream: Stream, chunk: Uint8Array) {
      summary.timing.firstOutputMs ??= elapsed(started);
      for (const [i, part] of decoders[stream].write(chunk).split("\n").entries()) {
        if (i) line(stream);
        if (part.length + buffers[stream].length > 4000) oversized[stream] = true;
        if (!oversized[stream]) buffers[stream] += part;
      }
    },
    async close() {
      clearInterval(timer);
      for (const stream of ["stdout", "stderr"] as const) {
        buffers[stream] += decoders[stream].end();
        if (buffers[stream] || oversized[stream]) line(stream);
        if (shortened[stream]) {
          const current = summary[stream];
          summary[stream] = [current.slice(0, 1000), failures[stream], current.slice(-4600)]
            .filter(Boolean)
            .join("\n[…]\n")
            .replace(/\p{Cs}/gu, "�");
        }
      }
      flush();
      await chain;
    },
  };
}

export interface ExecutionDeps {
  sandboxes: SandboxProvider;
  image: string;
  setupTimeoutMs: number;
  cache: PreparedWorkspaces;
  /** Verify provider access before checkout and before starting, including warm hits. */
  authorize: () => Promise<{ scm: ScmProvider; scope: string }>;
}
export async function executeCommand(
  deps: ExecutionDeps,
  claim: ExecutionClaim,
  send: Send,
  signal: AbortSignal,
): Promise<ExecutionResult> {
  const { repo, taskId, requesterId, revision } = claim;
  const { sandboxes, cache } = deps;
  const labels = { [TASK_LABEL]: taskId, [PRIVATE_LABEL]: "true" };
  const image = repo.sandboxImage ?? deps.image;
  const result: ExecutionResult = {
    exitCode: null,
    stdout: "",
    stderr: "",
    truncated: false,
    warm: false,
    durationMs: 0,
    timing: {},
  };
  let seed: Sandbox | undefined, box: Sandbox | undefined;
  let stage: ExecutionResult["failure"] = "infrastructure";
  let key = "";
  try {
    if (sandboxes.id !== "docker") throw new Error("Isolation unavailable");
    const sha = commitShaSchema.parse(revision.sha);
    const op = commandSchema.parse(claim.operation);
    stage = "access";
    const { scm, scope } = await deps.authorize();
    key = JSON.stringify([
      taskId,
      requesterId,
      repo.tlaId,
      repo.id,
      repo.slug,
      revision.provider,
      sha,
      scope,
      image,
      repo.setup,
      repo.verify,
    ]);
    signal.throwIfAborted();
    stage = "infrastructure";
    const provision = now();
    seed = cache.take(key);
    if (seed) {
      try {
        box = await sandboxes.create({
          image,
          labels,
          signal,
          privateWorkspace: { seed: seed.id },
        });
        result.warm = true;
        result.timing.reuseMs = elapsed(provision);
      } catch {
        await seed.destroy().catch(() => undefined);
        seed = undefined;
      }
    }
    if (seed) await send({ phase: "reused" });
    else {
      signal.throwIfAborted();
      seed = await sandboxes.create({ image, labels, signal, privateWorkspace: "prepare" });
      result.timing.provisionMs = elapsed(provision);
      const setupBox = seed;
      const guarded: Sandbox = {
        ...seed,
        async readFile(path) {
          const file = shellQuote(path);
          const read = await setupBox.exec(
            `test -f ${file} && ! test -L ${file} && head -c 262144 -- ${file}`,
            { timeoutMs: 10000, signal },
          );
          if (read.exitCode !== 0) throw new Error("Cannot read setup metadata");
          return Buffer.from(read.stdout);
        },
        exec: (cmd, options) => setupBox.exec(cmd, { timeoutMs: 30000, ...options, signal }),
      };
      stage = "checkout";
      await send({ phase: "checkout" });
      const checkout = now();
      const transport = await scm.getCloneAccess(repo.slug);
      if (!transport.snapshot || !seed.freeze) throw new Error("Missing isolated transport");
      const bytes = await transport.snapshot(sha, signal);
      const checked = await guarded.exec(
        `git init -q ${sha.length === 64 ? "--object-format=sha256" : ""} && git config core.hooksPath /dev/null && git unpack-objects -q && echo ${sha} >.git/shallow && git checkout -q --detach ${sha} && git rev-parse HEAD`,
        { stdin: bytes, timeoutMs: 120000 },
      );
      if (checked.exitCode !== 0 || checked.stdout.trim() !== sha)
        throw new Error("Checkout failed");
      result.actualSha = sha;
      result.timing.checkoutMs = elapsed(checkout);
      stage = "setup";
      await send({ phase: "setup" });
      const start = now();
      const setup = repo.setup ?? (await planVerification(guarded, repo)).setup;
      const checks = await runSetup(guarded, setup, deps.setupTimeoutMs);
      result.timing.setupMs = elapsed(start);
      if (checks.some((c) => c.exitCode !== 0)) throw new Error("Setup failed");
      signal.throwIfAborted();
      await seed.freeze();
      stage = "infrastructure";
      const copying = now();
      box = await sandboxes.create({ image, labels, signal, privateWorkspace: { seed: seed.id } });
      result.timing.provisionMs += elapsed(copying);
    }
    if (!box) throw new Error("Missing workspace");
    signal.throwIfAborted();
    stage = "setup";
    const checked = await box.exec("git rev-parse HEAD && git diff --quiet HEAD --", {
      signal,
      timeoutMs: 15000,
    });
    if (checked.exitCode !== 0 || checked.stdout.trim() !== sha)
      throw new Error("Workspace changed");
    result.actualSha = sha;
    stage = "start";
    const dir = await box.exec("realpath -e -- " + shellQuote(op.cwd), { signal, timeoutMs: 5000 });
    const path = dir.stdout.trim();
    if (
      dir.exitCode !== 0 ||
      !(path === box.workdir || path.startsWith(box.workdir + "/")) ||
      path.includes("\n")
    )
      throw new Error("Invalid directory");
    stage = "access";
    if ((await deps.authorize()).scope !== scope) throw new Error("Access changed");
    signal.throwIfAborted();
    stage = "infrastructure";
    await send({ phase: "running", actualSha: sha });
    signal.throwIfAborted();
    stage = "uncertain";
    const start = now();
    const log = commandLog(send, result, start);
    try {
      const output = await box.exec(op.command, {
        cwd: path,
        signal,
        timeoutMs: op.timeoutSeconds * 1000,
        env: { CI: "true" },
        onOutput: (stream, chunk) => log.push(stream, chunk),
      });
      result.durationMs = elapsed(start);
      if (output.timedOut) result.failure = "timeout";
      else if (output.exitCode === 125 || output.exitCode === 137) result.failure = "uncertain";
      else {
        result.exitCode = output.exitCode;
        if ([126, 127].includes(output.exitCode)) result.failure = "start";
      }
    } finally {
      await log.close();
    }
    signal.throwIfAborted();
  } catch {
    result.failure = stage;
  } finally {
    const release = now();
    await box?.destroy().catch(() => {
      result.failure = "infrastructure";
    });
    if (seed) {
      if (result.failure || signal.aborted) await seed.destroy().catch(() => undefined);
      else await cache.put(key, seed).catch(() => seed?.destroy().catch(() => undefined));
    }
    result.timing.releaseMs = elapsed(release);
  }
  return result;
}
