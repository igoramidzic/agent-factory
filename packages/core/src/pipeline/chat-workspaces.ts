import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  commandSchema,
  commitShaSchema,
  type BoxFailure,
  type ExecutionResult,
} from "../api-contract";
import type {
  ExecutionClaim,
  ExecutionUpdate,
  RepositoryCheckout,
  SavedDrafts,
} from "../ports/execution";
import { RepositoryError } from "../ports/repository";
import {
  CHAT_LABEL,
  OFFLINE_ENV,
  TASK_LABEL,
  type Sandbox,
  type SandboxProvider,
  type SandboxSpec,
  type SandboxStep,
} from "../ports/sandbox";
import type { ScmProvider } from "../ports/scm";
import { captureContent, content, validateContent, type DraftContent } from "./drafts";
import { checkoutSnapshot, commandLog, sanitizeExecutionText } from "./execution";
import {
  compareNetwork,
  NETWORK_CHECK_MS,
  type NetworkSide,
  type NetworkTargets,
} from "./network-check";
import { NON_INTERACTIVE_ENV, planSetup, type Checkout } from "./setup";
import { checkoutsOf, inFolder, worksIn } from "./shared-checkout";
import { shellQuote } from "./shell";

type Send = (update: ExecutionUpdate) => Promise<void>;

export interface ChatWorkspaceOptions {
  sandboxes: SandboxProvider;
  /** Used when neither the repository nor the chat's environment names an image. */
  image: string;
  /** Limit for each setup command of a new workspace. */
  setupTimeoutMs: number;
  /** A workspace nobody used for this long is removed. Its draft stays in the database. */
  idleMs: number;
  /** Live workspaces kept at once. The least recently used one makes room. */
  max: number;
  /** Names this process on every workspace it makes, so that it removes only its own. */
  owner: string;
  /** A shared container runtime may also serve another live API process. */
  abandoned?: (owner: string) => boolean;
  /** Told why a command failed. The chat only learns at which stage. */
  warn?: (message: string) => void;
  /** How boxes started and commands ended, for the operator. Never what a command was or printed. */
  log?: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
  /** What to try from the service too when a box cannot reach its package registry. */
  network?: { targets: NetworkTargets; service: NetworkSide };
  /** Wait before starting a box again. Default one second, then two. */
  startRetryMs?: number;
}

const START_ATTEMPTS = 3;
/** A start this slow is not tried again: the requester has waited long enough. */
const START_LIMIT_MS = 60_000;

class BoxError extends Error {
  constructor(
    readonly problem: BoxFailure,
    message: string,
  ) {
    super(message);
  }
}

/** What the caller verified for this command: the hosts, and the image the chat runs in. */
export interface ChatAccess {
  scm: (provider: string) => Pick<ScmProvider, "snapshot">;
  image?: string | undefined;
}

/** One repository of a box. */
interface Place {
  /** Names the commit and the setup it was made with. */
  key: string;
  folder: string;
  /** The draft whose files the checkout holds now. */
  applied?: DraftContent;
  /** Its setup ran. It waits for the first command that works in the repository. */
  ready?: true;
}

interface Workspace {
  key: string;
  box: Sandbox;
  /** The repositories that are checked out, by ID. */
  places: Map<string, Place>;
  /** Shown once, with the next command: why setup stopped early. */
  setupNote?: string;
  /** The chat was told that this workspace has no network. */
  toldOffline?: boolean;
  /** A server that setup needed and the box could not reach. */
  unreachable?: string;
  busy: boolean;
  used: number;
  timer?: NodeJS.Timeout;
}

const NO_NETWORK =
  "[box] This box has no network access. Nothing can be downloaded, so trying again will not help. Only packages already in the box can be used.\n";

// Fixed programs. Paths and file contents travel on stdin or come from git, never in the script.
const WRITE = String.raw`
const fs = require("node:fs"), path = require("node:path");
for (const f of JSON.parse(fs.readFileSync(0, "utf8"))) {
  let dir = ".";
  for (const part of f.path.split("/").slice(0, -1)) {
    dir += "/" + part;
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.rmSync(f.path, { recursive: true, force: true });
  if (f.text === null) continue;
  fs.mkdirSync(path.dirname(f.path), { recursive: true });
  fs.writeFileSync(f.path, f.text, { mode: f.mode === "100755" ? 0o755 : 0o644 });
}
`;
const CAPTURE = String.raw`
const fs = require("node:fs"), cp = require("node:child_process");
const sha = process.argv[1];
const git = (...args) =>
  cp.execFileSync("git", ["--literal-pathspecs", ...args], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
const list = (...args) => git(...args).toString("utf8").split("\0").filter(Boolean);
const text = (bytes) => {
  if (bytes.length > 262144 || bytes.includes(0)) return undefined;
  const value = bytes.toString("utf8");
  return Buffer.from(value).equals(bytes) ? value : undefined;
};
const paths = [
  ...new Set([
    ...list("diff", "--name-only", "-z", "--no-renames", sha, "--"),
    ...list("ls-files", "--others", "--exclude-standard", "-z"),
  ]),
].sort();
const files = [], skipped = [];
let total = 0;
for (const path of paths) {
  if (total >= 4194304 || files.length >= 400) { skipped.push(path); continue; }
  const entry = git("ls-tree", "-z", sha, "--", path).toString("utf8");
  const base = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(entry);
  const info = fs.lstatSync(path, { throwIfNoEntry: false });
  let before = null, after = null, mode = "100644";
  if (base) {
    mode = base[1];
    before = base[2] === "blob" && /^100/.test(mode) ? text(git("cat-file", "blob", base[3])) : undefined;
  }
  if (info) {
    after = info.isFile() && info.size <= 262144 ? text(fs.readFileSync(path)) : undefined;
    mode = info.mode & 0o111 ? "100755" : "100644";
  }
  if (before === undefined || after === undefined) {
    skipped.push(path);
    continue;
  }
  total += (before ?? "").length + (after ?? "").length;
  files.push({ path, before, after, mode });
}
console.log(JSON.stringify({ files, skipped }));
`;

// A package manager tries every package several times, minutes apart. This many
// failed connections are worth a look at whether the server can be reached at all.
const CONNECTION_FAILURES = 20;
const CONNECTION_ERROR =
  /connection reset|connection refused|socket hang up|network is unreachable|no route to host|could not resolve host|name resolution|name or service not known|connection timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/i;
// Any answer counts as reached, a refused certificate included: only the
// connection is in question. Uses the proxy that commands in the box use.
const PROBE = String.raw`
const [url, tries] = process.argv.slice(1);
const failed = /^(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;
(async () => {
  for (let i = 0; i < Number(tries); i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    } catch (error) {
      const codes = [error.cause?.code, ...(error.cause?.errors ?? []).map((e) => e.code)];
      if (error.name === "TimeoutError" || codes.some((code) => failed.test(code))) continue;
    }
    return console.log("reached");
  }
  console.log("unreachable");
})().then(() => process.exit(0));
`;

/** Notices when a command's output is mostly failed connections, and to where. */
function connectionWatch(onMany: (origin: string) => void) {
  const rest = { stdout: "", stderr: "" };
  let count = 0;
  let origin: string | undefined;
  return {
    /** The server the last failed connection was for. */
    get origin() {
      return origin;
    },
    push(stream: "stdout" | "stderr", chunk: Uint8Array) {
      const lines = (rest[stream] + Buffer.from(chunk).toString("utf8")).split("\n");
      rest[stream] = lines.pop()!.slice(-4000);
      for (const line of lines) {
        if (!CONNECTION_ERROR.test(line)) continue;
        const url = /https?:\/\/[^\s"'<>()]+/.exec(line)?.[0];
        // The origin alone: a registry address can carry a sign-in.
        if (url && URL.canParse(url)) origin = new URL(url).origin;
        if (++count < CONNECTION_FAILURES || !origin) continue;
        count = 0;
        onMany(origin);
      }
    },
  };
}

const node = (program: string, ...args: string[]) =>
  ["node", "--input-type=commonjs", "-e", shellQuote(program), ...args.map(shellQuote)].join(" ");
/** The box as one repository in it sees it. */
const inside = (box: Sandbox, folder: string): Checkout =>
  folder
    ? {
        exec: (command, options) => box.exec(command, { cwd: folder, ...options }),
        readFile: (path) => box.readFile(folder + "/" + path),
      }
    : box;
const placeKey = ({ folder, repo, revision }: RepositoryCheckout) =>
  JSON.stringify([folder, repo.slug, revision.provider, revision.sha, repo.setup]);
const now = () => Date.now();
const elapsed = (start: number) => Math.max(0, Math.round(Date.now() - start));
/** Sanitized for the log. */
const text = (error: unknown) =>
  sanitizeExecutionText(error instanceof Error ? error.message : String(error)).slice(0, 1000);

/** How many files the drafts hold, with what a command left in place of what was there. */
export const savedFiles = (checkouts: RepositoryCheckout[], left: SavedDrafts = []) =>
  checkouts.reduce(
    (sum, { repo, draft }) =>
      sum + ((left.find((one) => one.repository === repo.id)?.draft ?? draft)?.files.length ?? 0),
    0,
  );

/**
 * One box per chat, kept between commands. It holds the chat's repository, or all of them side by
 * side. A command sees what the last one left: installed dependencies, build output, edited files.
 * The saved drafts are the durable copy of the work. A workspace that is lost or removed is built
 * again from the pinned commits and those drafts.
 */
export class ChatWorkspaces {
  private readonly live = new Map<string, Workspace>();
  constructor(private readonly options: ChatWorkspaceOptions) {}

  get size() {
    return this.live.size;
  }

  /** Remove a chat's workspace. Its draft is untouched. */
  async release(taskId: string) {
    const workspace = this.live.get(taskId);
    if (!workspace) return;
    this.live.delete(taskId);
    clearTimeout(workspace.timer);
    // Whatever is left keeps its memory until the next sweep, so say so.
    await workspace.box
      .destroy()
      .catch((error: unknown) => this.warn(`Could not remove a chat workspace: ${text(error)}`));
  }

  private warn(message: string) {
    this.options.warn?.(message);
  }

  async close() {
    await Promise.all([...this.live.keys()].map((taskId) => this.release(taskId)));
  }

  /** Clean our strays and, on startup, workspaces whose owner is known to have exited. */
  sweep(startup = false) {
    return this.options.sandboxes.cleanup(Number.POSITIVE_INFINITY, (labels, ageMs) => {
      const owner = labels[CHAT_LABEL];
      if (!owner) return Promise.resolve(false);
      if (owner !== this.options.owner) return startup && this.options.abandoned?.(owner) === true;
      return Promise.resolve(ageMs > 60_000 && !this.live.has(labels[TASK_LABEL] ?? ""));
    });
  }

  private async evict() {
    while (this.live.size >= this.options.max) {
      if (!(await this.releaseIdle())) throw new BoxError("busy", "Every workspace is busy");
    }
  }

  /** Remove the idle workspace that was used longest ago. */
  private async releaseIdle() {
    const [idle] = [...this.live].filter(([, w]) => !w.busy).sort((a, b) => a[1].used - b[1].used);
    if (idle) await this.release(idle[0]);
    return !!idle;
  }

  /**
   * Nothing has run yet, so a box that did not start is safe to try again. Boxes
   * can share one machine's memory, so an idle one makes room first.
   */
  private async start(claim: ExecutionClaim, spec: SandboxSpec, signal: AbortSignal) {
    const started = now();
    for (let attempt = 1; ; attempt++) {
      const begun = now();
      const steps: SandboxStep[] = [];
      const log = (level: "info" | "warn", message: string, error?: unknown) =>
        this.options.log?.(
          level,
          {
            chat: claim.taskId,
            command: claim.id,
            attempt,
            ms: elapsed(begun),
            boxes: this.live.size,
            network: !this.options.sandboxes.offline,
            // Boxes can share this service's memory.
            availableMemoryMb: Math.round(process.availableMemory() / 1024 / 1024),
            steps: steps.map((step) =>
              Object.fromEntries(
                Object.entries(step).map(([k, v]) => [k, typeof v === "string" ? text(v) : v]),
              ),
            ),
            ...(error !== undefined && { error: text(error) }),
          },
          message,
        );
      try {
        const box = await this.options.sandboxes.create({
          ...spec,
          onStep: (step) => steps.push(step),
        });
        log("info", "Chat box started");
        return box;
      } catch (error) {
        signal.throwIfAborted();
        log("warn", "Chat box did not start", error);
        if (attempt >= START_ATTEMPTS || elapsed(started) > START_LIMIT_MS)
          throw new BoxError("create", text(error));
        this.warn(
          `Chat command ${claim.id}: box start ${attempt} of ${START_ATTEMPTS} failed: ${text(error)}`,
        );
        await this.releaseIdle();
        await sleep(attempt * (this.options.startRetryMs ?? 1000), undefined, { signal });
      }
    }
  }

  /** Whether the box can connect to a server. True when that cannot be told. */
  private async reaches(box: Checkout, origin: string, tries: number, signal: AbortSignal) {
    const probe = await box
      .exec(node(PROBE, origin, String(tries)), {
        signal,
        timeoutMs: tries * 7000,
        env: { NODE_USE_ENV_PROXY: "1" },
      })
      .catch(() => undefined);
    return probe?.exitCode !== 0 || probe.stdout.trim() !== "unreachable";
  }

  /** The same connections from the box and from this service: which of them is blocked? */
  private async compare(box: Sandbox, claim: ExecutionClaim, signal: AbortSignal) {
    const { network } = this.options;
    if (!network) return "";
    const results = await compareNetwork(
      network.targets,
      async (program, input) =>
        (await box.exec(node(program), { signal, stdin: input, timeoutMs: NETWORK_CHECK_MS }))
          .stdout,
      network.service,
      signal,
    );
    signal.throwIfAborted();
    this.options.log?.(
      "warn",
      { chat: claim.taskId, command: claim.id, results },
      "Box and service network compared",
    );
    return [
      "[box] The same connections from this box and from the service that runs it:",
      ...results.map((r) => `  ${r.route}: box ${r.box}, service ${r.service}`),
      "",
    ].join("\n");
  }

  /**
   * One setup command. It is stopped when the server it downloads from proves to
   * be out of reach: left alone it would retry until its time limit.
   */
  private async setupStep(box: Checkout, command: string, timeoutMs: number, signal: AbortSignal) {
    const stop = new AbortController();
    const either = AbortSignal.any([signal, stop.signal]);
    let checking: Promise<string | undefined> | undefined;
    const check = (origin: string) =>
      (checking ??= this.reaches(box, origin, 3, signal).then((reached) => {
        checking = undefined;
        if (reached) return undefined;
        stop.abort();
        return origin;
      }));
    let found: Promise<string | undefined> | undefined;
    const watch = connectionWatch((origin) => {
      found = check(origin);
    });
    const run = await box.exec(command, {
      signal: either,
      timeoutMs,
      env: NON_INTERACTIVE_ENV,
      onOutput: (stream, chunk) => {
        if (!this.options.sandboxes.offline) watch.push(stream, chunk);
      },
    });
    signal.throwIfAborted();
    const stopped = stop.signal.aborted;
    const failed = stopped || run.exitCode !== 0 || run.timedOut;
    // A command that gave up by itself may have met the same wall.
    const unreachable = failed
      ? ((await found) ?? (watch.origin && (await check(watch.origin))))
      : undefined;
    signal.throwIfAborted();
    return { run, failed, stopped, unreachable };
  }

  private async write(
    box: Checkout,
    from: DraftContent | undefined,
    to: DraftContent | undefined,
    signal: AbortSignal,
  ) {
    const next = new Map(to?.files.map((f) => [f.path, f]));
    // A path the next draft leaves alone goes back to what the commit holds.
    const files = [
      ...(from?.files ?? [])
        .filter((f) => !next.has(f.path))
        .map((f) => ({ path: f.path, text: f.before, mode: f.mode })),
      ...(to?.files ?? []).map((f) => ({ path: f.path, text: f.after, mode: f.mode })),
    ];
    if (!files.length) return;
    const run = await box.exec(node(WRITE), {
      signal,
      timeoutMs: 60000,
      stdin: JSON.stringify(files),
    });
    if (run.exitCode !== 0) throw new Error("Could not write the draft");
  }

  private async open(
    claim: ExecutionClaim,
    checkouts: RepositoryCheckout[],
    access: ChatAccess,
    result: ExecutionResult,
    send: Send,
    signal: AbortSignal,
    stage: (next: NonNullable<ExecutionResult["failure"]>) => void,
  ): Promise<Workspace> {
    const { taskId, environment } = claim;
    const [only] = checkouts.length === 1 ? checkouts : [];
    const image = only?.repo.sandboxImage ?? access.image ?? this.options.image;
    const key = JSON.stringify([
      image,
      environment?.id,
      environment?.version,
      // The only repository fills the box. Several come and go in one that stays.
      checkouts.some(({ folder }) => folder) || checkouts.map(placeKey),
    ]);
    const existing = this.live.get(taskId);
    if (existing?.busy) throw new BoxError("busy", "Workspace busy");
    if (existing?.key === key) {
      clearTimeout(existing.timer);
      existing.busy = true;
      const alive = await existing.box
        .exec(
          [...existing.places.values()]
            .map(({ folder }) => `git -C ${shellQuote(folder || ".")} rev-parse --git-dir`)
            .join(" && "),
          { signal, timeoutMs: 15000 },
        )
        .catch(() => undefined);
      if (alive?.exitCode === 0) {
        try {
          const held = existing.places;
          const same = (one: RepositoryCheckout) => held.get(one.repo.id)?.key === placeKey(one);
          if (held.size === checkouts.length && checkouts.every(same)) {
            result.warm = true;
            await send({ phase: "reused" });
          } else await this.checkout(existing, checkouts, access, result, send, signal, stage);
          return existing;
        } catch (error) {
          await this.release(taskId);
          throw error;
        }
      }
    }
    // Another commit, image or setup: nothing in the old checkout can be trusted to fit.
    if (existing) await this.release(taskId);
    signal.throwIfAborted();
    await this.evict();
    const provision = now();
    const box = await this.start(
      claim,
      {
        image,
        signal,
        ownHome: true,
        labels: { [TASK_LABEL]: taskId, [CHAT_LABEL]: this.options.owner },
      },
      signal,
    );
    const workspace: Workspace = { key, box, places: new Map(), busy: true, used: now() };
    this.live.set(taskId, workspace);
    try {
      result.timing.provisionMs = elapsed(provision);
      await this.checkout(workspace, checkouts, access, result, send, signal, stage);
      return workspace;
    } catch (error) {
      // A half-built checkout is never kept.
      await this.release(taskId);
      throw error;
    }
  }

  /** Checks out what the box does not hold yet at this commit, and removes what the chat gave up. */
  private async checkout(
    { box, places }: Workspace,
    checkouts: RepositoryCheckout[],
    access: ChatAccess,
    result: ExecutionResult,
    send: Send,
    signal: AbortSignal,
    stage: (next: NonNullable<ExecutionResult["failure"]>) => void,
  ) {
    stage("checkout");
    await send({ phase: "checkout" });
    const started = now();
    const missing = checkouts.filter((one) => places.get(one.repo.id)?.key !== placeKey(one));
    const stale = [...places].filter(
      ([id, { key }]) => !checkouts.some((one) => one.repo.id === id && placeKey(one) === key),
    );
    const folders = (list: { folder: string }[]) =>
      list.flatMap(({ folder }) => (folder ? [shellQuote(folder)] : [])).join(" ");
    const remove = folders(stale.map(([, place]) => place));
    const make = folders(missing);
    if (remove || make) {
      const made = await box.exec(
        [remove && "rm -rf -- " + remove, make && "mkdir -- " + make].filter(Boolean).join(" && "),
        { signal, timeoutMs: 60000 },
      );
      if (made.exitCode !== 0) throw new Error("Could not prepare the folders");
    }
    for (const [id] of stale) places.delete(id);
    const packs = await Promise.all(
      missing.map(({ repo, revision }) =>
        access.scm(revision.provider).snapshot(repo.slug, revision.sha, signal),
      ),
    );
    for (const [i, one] of missing.entries()) {
      const { folder, repo, revision } = one;
      await checkoutSnapshot(box, revision.sha, packs[i]!, signal, folder || ".");
      places.set(repo.id, { key: placeKey(one), folder });
    }
    result.timing.checkoutMs = elapsed(started);
    stage("infrastructure");
  }

  /** Installs what these repositories need, each from its commit as it is without the draft. */
  private async prepare(
    workspace: Workspace,
    claim: ExecutionClaim,
    checkouts: RepositoryCheckout[],
    result: ExecutionResult,
    send: Send,
    signal: AbortSignal,
  ) {
    const { box, places } = workspace;
    const steps: { place: Place; command: string }[] = [];
    for (const { repo } of checkouts) {
      const place = places.get(repo.id)!;
      if (place.ready) continue;
      if (place.applied) {
        await this.write(inside(box, place.folder), place.applied, undefined, signal);
        delete place.applied;
      }
      const { folder } = place;
      for (const command of await planSetup(inside(box, folder), repo, folder))
        steps.push({ place, command });
      place.ready = true;
    }
    const started = now();
    const failures = new Set<Place>();
    for (const [index, { place, command }] of steps.entries()) {
      if (failures.has(place)) continue;
      signal.throwIfAborted();
      const timeoutMs = this.options.setupTimeoutMs;
      await send({
        phase: "setup",
        progress: { step: index + 1, total: steps.length, timeoutMs },
      });
      const begun = now();
      const { run, failed, stopped, unreachable } = await this.setupStep(
        inside(box, place.folder),
        command,
        timeoutMs,
        signal,
      );
      if (failed || index === steps.length - 1)
        this.options.log?.(
          failed ? "warn" : "info",
          {
            chat: claim.taskId,
            command: claim.id,
            step: index + 1,
            steps: steps.length,
            exitCode: run.exitCode,
            timedOut: run.timedOut,
            unreachable,
            stepMs: elapsed(begun),
            ms: elapsed(started),
            network: !this.options.sandboxes.offline,
          },
          failed ? "Chat box setup failed" : "Chat box setup finished",
        );
      if (!failed) continue;
      failures.add(place);
      // The checkout is still useful. The model sees why and can install by hand.
      let note =
        "[workspace setup] " +
        (place.folder && place.folder + ": ") +
        command +
        (stopped ? " was stopped" : run.timedOut ? " timed out" : " exited with " + run.exitCode) +
        "\n" +
        (run.stdout + "\n" + run.stderr).trim().slice(-1200) +
        "\n";
      if (this.options.sandboxes.offline) {
        if (!workspace.toldOffline) note += NO_NETWORK;
        workspace.toldOffline = true;
      } else if (unreachable && workspace.unreachable !== unreachable) {
        note += `[box] This box cannot reach ${unreachable}, so trying again will not help. Package managers run offline here until it can: only packages already in the box can be used.\n`;
        workspace.unreachable = unreachable;
        note += await this.compare(box, claim, signal);
      }
      workspace.setupNote = (workspace.setupNote ?? "") + note;
    }
    if (steps.length) result.timing.setupMs = elapsed(started);
    return steps.length > 0;
  }

  /** Run one queued command for a chat. Never throws: every outcome is a result. */
  async run(
    claim: ExecutionClaim,
    authorize: () => Promise<ChatAccess>,
    send: Send,
    signal: AbortSignal,
  ): Promise<{ result: ExecutionResult; drafts: SavedDrafts }> {
    const { revision, taskId } = claim;
    const checkouts = checkoutsOf(claim);
    const result: ExecutionResult = {
      exitCode: null,
      stdout: "",
      stderr: "",
      truncated: false,
      warm: false,
      durationMs: null,
      timing: {},
    };
    let failure: NonNullable<ExecutionResult["failure"]> = "infrastructure";
    const stage = (next: typeof failure) => {
      failure = next;
    };
    let workspace: Workspace | undefined;
    const drafts: SavedDrafts = [];
    let keep = false;
    try {
      const sha = commitShaSchema.parse(revision.sha);
      const op = commandSchema.parse(claim.operation);
      if (
        claim.edit ||
        claim.proposal ||
        claim.digest !== claim.draft?.digest ||
        claim.draftRevision !== claim.draft?.id ||
        (claim.baseline && checkouts.some(({ draft }) => draft)) ||
        new Set(checkouts.map(({ folder }) => folder)).size !== checkouts.length ||
        (checkouts.length > 1 && !checkouts.every(({ folder }) => folder))
      )
        throw new Error("Invalid command");
      const wanted = checkouts.map(
        ({ draft, revision }) => draft && validateContent(revision, draft),
      );
      stage("access");
      const access = await authorize();
      stage("infrastructure");
      workspace = await this.open(claim, checkouts, access, result, send, signal, stage);
      const prepared = await this.prepare(
        workspace,
        claim,
        worksIn(checkouts, op),
        result,
        send,
        signal,
      );
      const { box } = workspace;
      const places = checkouts.map(({ repo }) => workspace!.places.get(repo.id)!);
      result.actualSha = sha;
      stage("restore");
      /** The same checkouts without any draft: tracked files and new files go, installs stay. */
      const reset = async () => {
        const runs = await Promise.all(
          checkouts.map(({ folder, revision }) =>
            box.exec(`git reset -q --hard ${revision.sha} && git clean -fdq`, {
              signal,
              timeoutMs: 60000,
              cwd: folder || ".",
            }),
          ),
        );
        return runs.every((run) => run.exitCode === 0 && !run.timedOut);
      };
      if (claim.baseline) {
        if (!(await reset())) throw new Error("Could not restore the base");
        for (const place of places) delete place.applied;
      } else {
        const behind = places.flatMap((place, i) =>
          place.applied?.digest === wanted[i]?.digest ? [] : [{ place, draft: wanted[i] }],
        );
        if (behind.some(({ draft }) => draft)) await send({ phase: "progress", step: "restoring" });
        const restoring = now();
        for (const { place, draft } of behind) {
          await this.write(inside(box, place.folder), place.applied, draft, signal);
          if (draft) place.applied = draft;
          else delete place.applied;
        }
        if (behind.length) result.timing.restoreMs = elapsed(restoring);
      }
      stage("start");
      const dir = await box.exec("cd -P -- " + shellQuote(op.cwd) + " && pwd -P", {
        signal,
        timeoutMs: 5000,
      });
      const path = dir.stdout.trim();
      const root = (await box.exec("pwd -P", { signal, timeoutMs: 5000 })).stdout.trim();
      if (
        dir.exitCode !== 0 ||
        !root ||
        !(path === root || path.startsWith(root + "/")) ||
        path.includes("\n")
      )
        throw new Error("Invalid directory");
      stage("access");
      await authorize();
      signal.throwIfAborted();
      stage("infrastructure");
      // It may have been a passing fault. Setup itself has just looked.
      if (
        !prepared &&
        workspace.unreachable &&
        (await this.reaches(box, workspace.unreachable, 1, signal))
      )
        delete workspace.unreachable;
      await send({ phase: "running", actualSha: sha });
      signal.throwIfAborted();
      stage("uncertain");
      const start = now();
      const log = commandLog(send, result, start);
      if (workspace.setupNote) {
        log.push("stderr", Buffer.from(workspace.setupNote));
        delete workspace.setupNote;
      }
      try {
        const output = await box.exec(op.command, {
          cwd: path,
          signal,
          timeoutMs: op.timeoutSeconds * 1000,
          env: { ...(workspace.unreachable && OFFLINE_ENV), ...NON_INTERACTIVE_ENV },
          onOutput: (stream, chunk) => log.push(stream, chunk),
        });
        result.durationMs = elapsed(start);
        if (
          this.options.sandboxes.offline &&
          !workspace.toldOffline &&
          (output.exitCode !== 0 || output.timedOut)
        ) {
          const gap = output.stderr && !output.stderr.endsWith("\n") ? "\n" : "";
          log.push("stderr", Buffer.from(gap + NO_NETWORK));
          workspace.toldOffline = true;
        }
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
      keep = !result.failure;
      if (claim.baseline) {
        if (!(await reset())) keep = false;
      } else if (claim.capture && (!result.failure || result.failure === "timeout")) {
        const capturing = now();
        const captures = await Promise.all(
          checkouts.map((one) => this.capture(inside(box, one.folder), one, signal)),
        );
        result.timing.captureMs = elapsed(capturing);
        const incomplete = captures.includes(undefined);
        if (incomplete) keep = false;
        const unsaved: string[] = [];
        for (const [i, captured] of captures.entries()) {
          if (!captured) continue;
          const { folder, repo } = checkouts[i]!;
          const { draft, skipped } = captured;
          unsaved.push(...skipped.map((path) => inFolder(folder, path)));
          if (draft.digest === wanted[i]?.digest || !(wanted[i] || draft.files.length)) continue;
          drafts.push({ repository: repo.id, draft });
          places[i]!.applied = draft;
        }
        if (drafts.length || unsaved.length || incomplete)
          result.changes = {
            saved: savedFiles(checkouts, drafts),
            unsaved: unsaved.filter((path) => path.length <= 480).slice(0, 20),
            ...(incomplete && { incomplete }),
          };
      }
    } catch (error) {
      // The host is asked only before a command starts. Silence is not a refusal.
      const silent = error instanceof RepositoryError && error.code === "unreachable";
      if (silent) failure = "infrastructure";
      result.failure = signal.aborted ? "cancelled" : failure;
      if (!signal.aborted) {
        if (failure === "infrastructure")
          result.boxFailure = silent
            ? "unreachable"
            : error instanceof BoxError
              ? error.problem
              : "prepare";
        this.warn(
          `Chat command ${claim.id} failed (${[failure, result.boxFailure].filter(Boolean).join(": ")}): ${text(error)}`,
        );
      }
    } finally {
      if (result.failure === "uncertain" || result.failure === "cancelled") {
        result.durationMs = null;
        result.exitCode = null;
      }
      if (workspace) {
        workspace.box.quiesce?.();
        workspace.busy = false;
        workspace.used = now();
        if (!keep || signal.aborted) {
          // What a stopped or broken command left behind is unknown. Start clean next time.
          const release = now();
          await this.release(taskId);
          result.timing.releaseMs = elapsed(release);
        } else if (this.live.get(taskId) === workspace) {
          workspace.timer = setTimeout(
            () => void this.release(taskId),
            this.options.idleMs,
          ).unref();
        }
      }
    }
    this.options.log?.(
      result.failure && result.failure !== "cancelled" ? "warn" : "info",
      {
        chat: taskId,
        command: claim.id,
        failure: result.failure,
        boxFailure: result.boxFailure,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        reusedBox: result.warm,
        timing: result.timing,
      },
      "Chat command finished",
    );
    const saves = !result.failure || result.failure === "timeout";
    if (!saves && result.changes) result.changes.saved = savedFiles(checkouts);
    return { result, drafts: saves ? drafts : [] };
  }

  /** Undefined when the checkout could not be read: the command's own result still stands. */
  private async capture(
    box: Checkout,
    { revision, draft: saved }: RepositoryCheckout,
    signal: AbortSignal,
  ) {
    const read = await box
      .exec(node(CAPTURE, revision.sha), { signal, timeoutMs: 60000 })
      .catch(() => undefined);
    if (read?.exitCode !== 0) return undefined;
    try {
      const { files, skipped } = JSON.parse(read.stdout) as {
        files: { path: string; before: string | null; after: string | null; mode: string }[];
        skipped: string[];
      };
      const captured = captureContent(revision, randomUUID(), files);
      // A binary or oversized replacement must not turn a previous text edit
      // into a deletion. If the combined draft exceeds its limits, keep the
      // entire last saved revision and tell the caller capture was incomplete.
      const omitted = new Set([...skipped, ...captured.skipped]);
      const previous = saved?.files.filter((f) => omitted.has(f.path)) ?? [];
      const draft = previous.length
        ? content(revision, captured.draft.id, [...captured.draft.files, ...previous])
        : captured.draft;
      return {
        draft,
        skipped: [...omitted].filter((path) => typeof path === "string"),
      };
    } catch {
      return undefined;
    }
  }
}
