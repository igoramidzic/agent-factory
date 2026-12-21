import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { sensitive } from "../agent/repository";
import { commandSchema, commitShaSchema, type ExecutionResult } from "../api-contract";
import {
  isDevProcessCommand,
  type DevProcessRepos,
  type ExecutionClaim,
  type ExecutionUpdate,
} from "../ports/execution";
import {
  privateIsolation,
  PRIVATE_LABEL,
  TASK_LABEL,
  type Sandbox,
  type SandboxProvider,
  type PnpmMirror,
  type PackageRegistry,
  type TestService,
} from "../ports/sandbox";
import type { ScmProvider } from "../ports/scm";
import { planVerification } from "./verify";
import { allowsPublicDependencies, automaticDownloads } from "./automatic-dependencies";
import { detectTestServices } from "./test-services";
import { prepareServices, runPrivateSetup } from "./private-setup";
import { shellQuote } from "./shell";

import { materialize } from "./materialize";

// A warm seed carries a plan, never a running service or its data.
const servicePlans = new WeakMap<Sandbox, TestService[]>();
const preparedTree = new WeakMap<Sandbox, string>();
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
  /** Trusted dev job only. Never retain or reuse a process workspace. */
  devProcessRepos?: DevProcessRepos;
  sandboxes: SandboxProvider;
  image: string;
  setupTimeoutMs: number;
  deadline?: number;
  cache: PreparedWorkspaces;
  mirror?: PnpmMirror;
  registry?: PackageRegistry;
  automaticServices?: boolean;
  /** Verify provider access before checkout and before starting, including warm hits. */
  authorize: () => Promise<{ scm: ScmProvider; scope: string; image?: string }>;
}
export async function executeCommand(
  deps: ExecutionDeps,
  claim: ExecutionClaim,
  send: Send,
  signal: AbortSignal,
): Promise<ExecutionResult> {
  const result = await executeAttempt(deps, claim, send, signal, true);
  // Only a failed validation on a warm copy can fall back. No running
  // transition has been sent, so the requested operation cannot run twice.
  if (
    result.warm &&
    !signal.aborted &&
    !result.services &&
    result.setupFailure?.reason !== "service" &&
    (result.failure === "restore" || result.failure === "setup")
  ) {
    const cold = await executeAttempt(deps, claim, send, signal, false);
    cold.timing.reuseMs = result.timing.reuseMs;
    return cold;
  }
  return result;
}
async function executeAttempt(
  deps: ExecutionDeps,
  claim: ExecutionClaim,
  send: Send,
  signal: AbortSignal,
  allowWarm: boolean,
): Promise<ExecutionResult> {
  const { repo, taskId, requesterId, revision, draft, proposal } = claim;
  const { sandboxes, cache } = deps;
  const labels = { [TASK_LABEL]: taskId, [PRIVATE_LABEL]: "true" };
  const environment = claim.environment;
  // Neither user edits nor command side effects may outlive this task in the shared cache.
  let durableKey: string | undefined;
  const result: ExecutionResult = {
    exitCode: null,
    stdout: "",
    stderr: "",
    truncated: false,
    warm: false,
    durationMs: null,
    timing: {},
  };
  let seed: Sandbox | undefined, box: Sandbox | undefined;
  let stage: ExecutionResult["failure"] = "infrastructure";
  let key = "";
  const devProcess = sandboxes.id === "process" && isDevProcessCommand(deps.devProcessRepos, claim);
  try {
    if (!privateIsolation(sandboxes) && !devProcess) throw new Error("Isolation unavailable");
    const sha = commitShaSchema.parse(revision.sha);
    const op = commandSchema.parse(claim.operation);
    if (
      Boolean(claim.edit) !== Boolean(proposal) ||
      claim.digest !== draft?.digest ||
      claim.draftRevision !== draft?.id ||
      (proposal && repo.readOnly)
    )
      throw new Error("Invalid private operation");
    stage = "access";
    const { scm, scope, image: selected } = await deps.authorize();
    const image = repo.sandboxImage ?? selected ?? deps.image;
    stage = "setup";
    const bundle = proposal ? undefined : await deps.mirror?.(repo.id, signal);
    const registry =
      !proposal && !deps.mirror && allowsPublicDependencies(repo, environment)
        ? deps.registry
        : undefined;
    const servicesEnabled = deps.automaticServices && !environment && !proposal;
    const inputs = [
      ...(servicesEnabled ? ["test-services-v1"] : []),
      registry?.key ?? "offline-v1",
      environment?.id,
      environment?.version,
      environment?.profile,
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
      proposal ? "clean-editor" : [draft?.id, draft?.digest, bundle?.key],
    ];
    key = JSON.stringify([taskId, inputs]);
    if (!devProcess && environment && !draft && !proposal) durableKey = JSON.stringify(inputs);
    signal.throwIfAborted();
    stage = "infrastructure";
    const provision = now();
    seed = allowWarm && !devProcess ? cache.take(key) : undefined;
    if (allowWarm && !seed && durableKey && sandboxes.restorePrepared) {
      seed = await sandboxes.restorePrepared(durableKey, image, signal).catch(() => undefined);
    }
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
      const guarded = privateSandbox(seed, signal);
      stage = "checkout";
      await send({ phase: "checkout" });
      const checkout = now();
      const transport = await scm.getCloneAccess(repo.slug);
      if (!transport.snapshot || (!devProcess && !seed.freeze))
        throw new Error("Missing snapshot transport");
      const bytes = await transport.snapshot(sha, signal);
      await checkoutSnapshot(guarded, sha, bytes);
      result.actualSha = sha;
      result.timing.checkoutMs = elapsed(checkout);
      stage = "setup";
      const plan =
        !devProcess && !proposal && !repo.setup
          ? await planVerification(guarded, repo, "private")
          : undefined;
      if (servicesEnabled) servicePlans.set(seed, await detectTestServices(guarded, signal));
      const setup = proposal ? [] : (repo.setup ?? plan?.setup ?? []);
      const packages =
        registry && plan?.source !== "repo-file"
          ? { registry, downloads: await automaticDownloads(guarded, setup), signal }
          : undefined;
      if (draft && !proposal) {
        stage = "restore";
        await send({ phase: "progress", step: "restoring" });
        const restoring = now();
        preparedTree.set(seed, await materialize(seed, revision, draft, signal, "stage"));
        result.timing.restoreMs = elapsed(restoring);
        stage = "setup";
      }
      if (setup.length) {
        const settingUp = now();
        try {
          result.setupFailure = await runPrivateSetup(
            guarded,
            setup,
            deps.setupTimeoutMs,
            async (step, timeoutMs, total, registry) => {
              await send({
                phase: "setup",
                progress: { step, total, timeoutMs, ...(registry && { registry }) },
              });
            },
            deps.deadline,
            bundle,
            packages,
          );
          if (result.setupFailure) throw new Error("Setup failed");
        } finally {
          result.timing.setupMs = elapsed(settingUp);
        }
      }
      signal.throwIfAborted();
      stage = "infrastructure";
      if (devProcess) {
        // This checkout belongs to one command. The whole dev job exits after the claim.
        seed.quiesce?.();
        box = seed;
      } else {
        await send({
          phase: "copying",
          restoreMs: result.timing.restoreMs,
          setupMs: result.timing.setupMs,
        });
        await seed.freeze!();
        const copying = now();
        box = await sandboxes.create({
          image,
          labels,
          signal,
          privateWorkspace: { seed: seed.id },
        });
        result.timing.provisionMs += elapsed(copying);
      }
    }
    if (!box) throw new Error("Missing workspace");
    signal.throwIfAborted();
    stage = "setup";
    if (draft && !proposal) {
      stage = "restore";
      // Reject a changed index. Undo tracked setup side effects in this
      // disposable copy only, then validate the actual source again.
      const tree = preparedTree.get(seed);
      if (
        !tree ||
        (
          await box.exec(
            'test "$(git write-tree)" = ' +
              tree +
              " && git restore --worktree -- . && git diff --quiet --",
            { signal, timeoutMs: 30000 },
          )
        ).exitCode !== 0 ||
        (await materialize(box, revision, draft, signal, "verify")) !== tree
      )
        throw new Error("Workspace changed");
    }
    const checked = await box.exec(
      draft && !proposal ? "git rev-parse HEAD" : "git rev-parse HEAD && git diff --quiet HEAD --",
      {
        signal,
        timeoutMs: 15000,
      },
    );
    if (checked.exitCode !== 0 || checked.stdout.trim() !== sha)
      throw new Error("Workspace changed");
    result.actualSha = sha;
    if (proposal) {
      stage = "restore";
      if (draft) {
        await send({ phase: "progress", step: "restoring" });
        const start = now();
        await materialize(box, revision, draft, signal, "restore");
        result.timing.restoreMs = elapsed(start);
      }
      stage = "access";
      if ((await deps.authorize()).scope !== scope) throw new Error("Access changed");
      await send({ phase: "running", actualSha: sha });
      stage = "edit";
      await send({ phase: "progress", step: "editing" });
      const start = now();
      if (draft) await materialize(box, revision, draft, signal, "reset");
      await materialize(box, revision, proposal, signal, "restore");
      result.timing.editMs = elapsed(start);
      await send({ phase: "progress", step: "capturing" });
      const capture = now();
      await materialize(box, revision, proposal, signal, "verify");
      result.timing.captureMs = elapsed(capture);
      result.durationMs = elapsed(start);
      result.exitCode = 0;
      return result;
    }
    stage = "start";
    const dir = await box.exec(
      devProcess
        ? "cd -P -- " + shellQuote(op.cwd) + " && pwd -P"
        : "realpath -e -- " + shellQuote(op.cwd),
      { signal, timeoutMs: 5000 },
    );
    const path = dir.stdout.trim();
    if (
      dir.exitCode !== 0 ||
      !(path === box.workdir || path.startsWith(box.workdir + "/")) ||
      path.includes("\n")
    )
      throw new Error("Invalid directory");
    const services = servicePlans.get(seed) ?? [];
    let env: Record<string, string> = {};
    if (services.length) {
      stage = "infrastructure";
      await send({ phase: "services", services });
      const started = await prepareServices(box, services, signal);
      if (started.failure) {
        stage = "setup";
        result.setupFailure = started.failure;
        throw new Error("Service startup failed");
      }
      env = started.env;
      result.services = services;
    }
    stage = "access";
    if ((await deps.authorize()).scope !== scope) throw new Error("Access changed");
    stage = "setup";
    if ((await deps.mirror?.(repo.id, signal))?.key !== bundle?.key)
      throw new Error("Dependency policy changed");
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
        env: { ...env, CI: "true" },
        onOutput: (stream, chunk) => log.push(stream, chunk),
      });
      result.durationMs = elapsed(start);
      if (output.timedOut) result.failure = "timeout";
      else if (output.oomKilled || output.exitCode === 125 || output.exitCode === 137) {
        result.failure = "uncertain";
        if (output.oomKilled) result.oomKilled = true;
      } else {
        result.exitCode = output.exitCode;
        if ([126, 127].includes(output.exitCode)) result.failure = "start";
      }
    } finally {
      await log.close();
    }
    signal.throwIfAborted();
  } catch {
    result.failure = stage;
    if (
      stage === "setup" &&
      signal.reason instanceof Error &&
      signal.reason.name === "TimeoutError"
    )
      result.setupFailure = { reason: "timeout" };
  } finally {
    if (result.failure === "uncertain") {
      result.durationMs = null;
      result.exitCode = null;
    }
    const release = now();
    await box?.destroy().catch(() => {
      result.failure = "infrastructure";
      delete result.setupFailure;
    });
    if (seed && seed !== box) {
      if (devProcess || result.failure || signal.aborted)
        await seed.destroy().catch(() => undefined);
      else {
        const retained = durableKey && (await seed.retainPrepared?.(durableKey).catch(() => false));
        if (!retained)
          await cache.put(key, seed).catch(() => seed?.destroy().catch(() => undefined));
      }
    }
    result.timing.releaseMs = elapsed(release);
  }
  return result;
}

export function privateSandbox(setupBox: Sandbox, signal: AbortSignal): Sandbox {
  return {
    ...setupBox,
    async readFile(path) {
      const file = shellQuote(path);
      const read = await setupBox.exec(
        `test -f ${file} && ! test -L ${file} && head -c 262144 -- ${file}`,
        { timeoutMs: 10000, signal },
      );
      if (read.exitCode !== 0) throw new Error("Cannot read setup metadata");
      return Buffer.from(read.stdout);
    },
    exec: (cmd, options) =>
      setupBox.exec(cmd, {
        timeoutMs: 30000,
        ...options,
        signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
      }),
  };
}
export async function checkoutSnapshot(guarded: Sandbox, sha: string, bytes: Uint8Array) {
  commitShaSchema.parse(sha);
  const checked = await guarded.exec(
    `git init -q ${sha.length === 64 ? "--object-format=sha256" : ""} && git config core.hooksPath /dev/null && git unpack-objects -q && echo ${sha} >.git/shallow && git checkout -q --detach ${sha} && git rev-parse HEAD`,
    { stdin: bytes, timeoutMs: 120000 },
  );
  if (checked.exitCode !== 0 || checked.stdout.trim() !== sha) throw new Error("Checkout failed");
}
