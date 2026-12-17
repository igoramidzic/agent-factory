/**
 * Workspace mechanics: clone, checkpoint, restore, and reading the change back out.
 * All plain git, run through the sandbox port.
 *
 * A checkpoint is `git diff --cached --binary <base>` after `git add -A`. It
 * captures new, changed and deleted files (respecting .gitignore) regardless of
 * whether the agent committed, and re-applies onto a fresh clone.
 */

import type { CloneAccess, FileChange } from "../ports/scm";
import type { Sandbox } from "../ports/sandbox";
import { shellQuote, tail } from "./shell";

// Inside .git: private to this workspace, never part of the tree, untouched by `git clean`.
const PATCH_FILE = ".git/agent-factory.patch";
const PROGRESS_PATCH_FILE = ".git/agent-factory.progress.patch";
const SCRATCH_INDEX = ".git/agent-factory.index";
// Outside the (still empty) work directory, which the clone must find empty. Named
// after the sandbox: sandboxes that are directories on one machine share /tmp.
const bundleFile = (sandbox: Sandbox): string =>
  `/tmp/agent-factory-clone-${sandbox.id.replace(/[^A-Za-z0-9_.-]/g, "_")}.bundle`;
export const MAX_PATCH_BYTES = 20 * 1024 * 1024;

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

async function git(sandbox: Sandbox, command: string, what: string): Promise<string> {
  const result = await sandbox.exec(command, { timeoutMs: 10 * 60_000 });
  if (result.exitCode !== 0) {
    throw new WorkspaceError(
      `${what} failed: ${tail(result.stderr.trim() || result.stdout.trim(), 2000)}`,
    );
  }
  return result.stdout;
}

/** A single runner can retain one raw sandbox. Never retain a turn's abort
 * signal, monitor, agent session or credentials. */
export class WarmWorkspace {
  private entry?: { key: string; sandbox: Sandbox; baseSha: string };

  get ready(): boolean {
    return this.entry !== undefined;
  }

  async take(key: string) {
    const entry = this.entry;
    delete this.entry;
    if (entry?.key === key) return entry;
    await entry?.sandbox.destroy();
    return undefined;
  }

  keep(key: string, sandbox: Sandbox, baseSha: string) {
    sandbox.quiesce?.();
    this.entry = { key, sandbox, baseSha };
  }

  async close() {
    const entry = this.entry;
    delete this.entry;
    await entry?.sandbox.destroy();
  }
}

/** Reset to trusted inputs before planning checks. Never inject fresh Git
 * credentials into a checkout that has already run repository code. */
export async function refreshWorkspace(
  sandbox: Sandbox,
  access: CloneAccess,
  baseSha: string,
  refreshRefs: boolean,
) {
  // Never walk up into an enclosing checkout if a command removed .git.
  await git(
    sandbox,
    'test -d .git && test ! -L .git && test "$(git rev-parse --show-toplevel)" = "$(pwd -P)"',
    "Checking retained workspace",
  );
  if (refreshRefs) {
    if (!access.bundle && Object.keys(access.headers).length)
      throw new WorkspaceError("Fresh clone required");
    const source = access.bundle ? bundleFile(sandbox) : access.url;
    if (access.bundle) await sandbox.writeFile(source, await access.bundle());
    try {
      await git(
        sandbox,
        `git -c core.hooksPath=/dev/null fetch --quiet --prune --no-tags -- ${shellQuote(source)} '+refs/heads/*:refs/remotes/origin/*'`,
        "Refreshing branches",
      );
    } finally {
      if (access.bundle) await sandbox.exec(`rm -f ${shellQuote(source)}`);
    }
  }
  await git(
    sandbox,
    `git config core.hooksPath /dev/null && git reset --quiet --hard && git clean -qffdx && git checkout --quiet -f -B agent-factory-work ${shellQuote(baseSha)}`,
    "Preparing retained workspace",
  );
}

/** Clone into the (empty) workdir and check out `baseSha` on a local work branch. */
export async function cloneRepository(
  sandbox: Sandbox,
  access: CloneAccess,
  baseSha: string,
): Promise<void> {
  // Credentials reach git through its environment for this one command. They are
  // not written to .git/config, so nothing the agent runs later can read them.
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
  const headers = Object.entries(access.headers);
  if (headers.length > 0) {
    env.GIT_CONFIG_COUNT = String(headers.length);
    headers.forEach(([name, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = "http.extraHeader";
      env[`GIT_CONFIG_VALUE_${index}`] = `${name}: ${value}`;
    });
  }
  let clone;
  if (access.bundle) {
    // The repository arrives as bytes: this sandbox needs neither a route to the
    // code host nor a credential for it. The remote is renamed to the real URL
    // afterwards, for anything that reads it; nothing here can fetch from it.
    const bundle = await access.bundle();
    const file = bundleFile(sandbox);
    await sandbox.writeFile(file, bundle);
    clone = await sandbox.exec(
      `git clone --quiet --no-tags ${file} . && git remote set-url origin ${shellQuote(access.url)}; status=$?; rm -f ${file}; exit $status`,
      { env, timeoutMs: 15 * 60_000 },
    );
  } else {
    clone = await sandbox.exec(`git clone --quiet --no-tags ${shellQuote(access.url)} .`, {
      env,
      timeoutMs: 15 * 60_000,
    });
  }
  if (clone.exitCode !== 0) {
    throw new WorkspaceError(`Clone failed: ${tail(clone.stderr.trim(), 2000)}`);
  }
  await git(
    sandbox,
    [
      `git checkout --quiet -B agent-factory-work ${shellQuote(baseSha)}`,
      `git config user.name "agent-factory"`,
      `git config user.email "agent-factory@users.noreply.local"`,
      `git config core.hooksPath /dev/null`,
    ].join(" && "),
    "Checkout",
  );
}

/**
 * Stage everything and return the change as a binary patch against `baseSha`.
 *
 * `scratchIndex`: stage into a copy of the index, for a snapshot taken while an
 * agent is at work in the tree. Its own git commands then never meet a locked index.
 */
export async function captureDiff(
  sandbox: Sandbox,
  baseSha: string,
  options: { scratchIndex?: boolean } = {},
): Promise<string> {
  const file = options.scratchIndex ? PROGRESS_PATCH_FILE : PATCH_FILE;
  const diff = `git add -A . && git diff --cached --binary --full-index --no-color ${shellQuote(baseSha)} > ${file}`;
  await git(
    sandbox,
    options.scratchIndex
      ? `cp .git/index ${SCRATCH_INDEX} 2>/dev/null; export GIT_INDEX_FILE=${SCRATCH_INDEX}; ${diff}; status=$?; rm -f ${SCRATCH_INDEX}; exit $status`
      : diff,
    "Capturing the change",
  );
  const bytes = await sandbox.readFile(file);
  if (bytes.byteLength > MAX_PATCH_BYTES) {
    throw new WorkspaceError(
      `The change is ${Math.round(bytes.byteLength / 1024 / 1024)} MB, over the ${MAX_PATCH_BYTES / 1024 / 1024} MB limit.`,
    );
  }
  return new TextDecoder().decode(bytes);
}

export async function diffStat(sandbox: Sandbox, baseSha: string): Promise<string> {
  return (
    await git(sandbox, `git diff --cached --stat ${shellQuote(baseSha)}`, "Diff stat")
  ).trimEnd();
}

export async function applyPatch(sandbox: Sandbox, patch: string): Promise<void> {
  if (patch.trim().length === 0) return;
  await sandbox.writeFile(PATCH_FILE, patch);
  await git(
    sandbox,
    `git apply --index --binary --whitespace=nowarn ${PATCH_FILE}`,
    "Applying the checkpoint",
  );
}

/** Throw away whatever is in the tree and put back exactly `patch` on top of `baseSha`. */
export async function restoreWorkspace(
  sandbox: Sandbox,
  baseSha: string,
  patch: string,
): Promise<void> {
  await git(
    sandbox,
    `git checkout --quiet -B agent-factory-work ${shellQuote(baseSha)} && git reset --quiet --hard ${shellQuote(baseSha)} && git clean -qfd`,
    "Resetting the workspace",
  );
  await applyPatch(sandbox, patch);
}

export interface BranchMerge {
  /** The commit that was merged. */
  headSha: string;
  /** False when that commit already contained the base: nothing new came from the base. */
  mergedBase: boolean;
  /** Files left with conflict markers for the author to resolve. */
  conflicts: string[];
  /** The resulting tree, staged. `git diff --cached <tree>` shows later edits on top of it. */
  tree: string;
}

/**
 * Bring an existing branch's work into a workspace that sits on `baseSha`.
 *
 * `git merge --squash` leaves HEAD on the base and puts the merged result in the
 * index and tree, which is exactly the shape the rest of the pipeline expects:
 * "the change" is still the staged diff against the base. Conflicts stay in the
 * files as markers; they are the author's first job. The merge is deterministic,
 * so repeating it in a fresh sandbox gives the same tree. Returns null when the
 * clone does not have `commitish`.
 */
export async function mergeIntoWorkspace(
  sandbox: Sandbox,
  baseSha: string,
  commitish: string,
): Promise<BranchMerge | null> {
  const head = await sandbox.exec(
    `git rev-parse --verify --quiet ${shellQuote(`${commitish}^{commit}`)}`,
  );
  if (head.exitCode !== 0) return null;
  const headSha = head.stdout.trim();

  const contained = await sandbox.exec(
    `git merge-base --is-ancestor ${shellQuote(baseSha)} ${shellQuote(headSha)}`,
  );
  // Exit 1 is the normal outcome when files conflict; anything else is checked below.
  const merge = await sandbox.exec(`git merge --squash --no-commit ${shellQuote(headSha)}`, {
    timeoutMs: 10 * 60_000,
  });
  const unmerged = await git(
    sandbox,
    "git diff --name-only --diff-filter=U -z",
    "Listing conflicts",
  );
  const conflicts = unmerged.split("\0").filter((path) => path.length > 0);
  if (merge.exitCode !== 0 && conflicts.length === 0) {
    throw new WorkspaceError(
      `Merging ${commitish} into the base failed: ${tail(merge.stderr.trim() || merge.stdout.trim(), 2000)}`,
    );
  }
  const tree = await git(sandbox, "git add -A . && git write-tree", "Staging the merge");
  return { headSha, mergedBase: contained.exitCode !== 0, conflicts, tree: tree.trim() };
}

/** What the staged tree changes relative to another tree or commit, as text. */
export async function diffAgainst(sandbox: Sandbox, treeish: string): Promise<string> {
  const result = await sandbox.exec(`git add -A . && git diff --cached ${shellQuote(treeish)}`, {
    timeoutMs: 5 * 60_000,
  });
  return result.exitCode === 0 ? result.stdout : "";
}

/** A check that fails while any of `files` still holds a conflict marker. */
export function conflictMarkerCheck(files: readonly string[]): string {
  return `! grep -nE '^(<<<<<<<|>>>>>>>)( |$)' -- ${files.map(shellQuote).join(" ")}`;
}

export interface ChangeSet {
  changes: FileChange[];
  /** Paths that cannot be published through an API commit (submodules). */
  skipped: string[];
}

/** Read the staged change out of the sandbox as file contents. */
export async function listChanges(sandbox: Sandbox, baseSha: string): Promise<ChangeSet> {
  const status = await git(
    sandbox,
    `git add -A . && git diff --cached --name-status --no-renames -z ${shellQuote(baseSha)}`,
    "Listing changes",
  );
  const fields = status.split("\0").filter((field) => field.length > 0);
  const index = await git(sandbox, "git ls-files -s -z", "Reading the index");
  const modes = new Map<string, string>();
  for (const entry of index.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    modes.set(entry.slice(tab + 1), entry.slice(0, 6));
  }

  const changes: FileChange[] = [];
  const skipped: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const kind = fields[i];
    const path = fields[i + 1];
    if (kind === undefined || path === undefined) continue;
    if (kind.startsWith("D")) {
      changes.push({ path, kind: "delete" });
      continue;
    }
    const mode = modes.get(path);
    if (mode === "120000") {
      const link = await git(sandbox, `readlink -n -- ${shellQuote(path)}`, "Reading a symlink");
      changes.push({ path, kind: "upsert", mode, content: new TextEncoder().encode(link) });
    } else if (mode === "100644" || mode === "100755") {
      changes.push({ path, kind: "upsert", mode, content: await sandbox.readFile(path) });
    } else {
      skipped.push(path);
    }
  }
  return { changes, skipped };
}
