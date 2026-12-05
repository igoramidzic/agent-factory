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
  const clone = await sandbox.exec(`git clone --quiet --no-tags ${shellQuote(access.url)} .`, {
    env,
    timeoutMs: 15 * 60_000,
  });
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

/** Stage everything and return the change as a binary patch against `baseSha`. */
export async function captureDiff(sandbox: Sandbox, baseSha: string): Promise<string> {
  await git(
    sandbox,
    `git add -A . && git diff --cached --binary --full-index --no-color ${shellQuote(baseSha)} > ${PATCH_FILE}`,
    "Capturing the change",
  );
  const bytes = await sandbox.readFile(PATCH_FILE);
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
