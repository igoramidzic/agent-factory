import { createHash, randomUUID } from "node:crypto";
import type { RunOptions, RunResult } from "./process";

export type PreparedPolicy = { ttlMs: number; maxEntries: number };
type Cli = (args: string[], options?: RunOptions) => Promise<RunResult>;

// Separate from the worker/task labels. These owners are never started, never
// shown as manageable boxes and never swept according to an old task's lease.
export const PREPARED = "agent-factory.prepared-v1";
const KEY = "agent-factory.prepared-key";
const CREATED = "agent-factory.created-at";
const IMAGE_ID = /^(?:sha256:)?[a-f0-9]{64}$/;
type Entry = { id: string; key: string; created: number; image: string };

function parseEntry(line: string, factoryId: string): Entry[] {
  const match = /^\/?(af-sbx-[a-f0-9]{16})\|([^|]+)\|created\|(.+)$/.exec(line);
  if (!match || !IMAGE_ID.test(match[2]!)) return [];
  try {
    const labels = JSON.parse(match[3]!) as Record<string, string>;
    const key = labels[KEY];
    if (labels[PREPARED] !== factoryId || !key || !/^[a-f0-9]{64}$/.test(key)) return [];
    return [{ id: match[1]!, key, image: match[2]!, created: Number(labels[CREATED]) }];
  } catch {
    return [];
  }
}

/** Runtime CLIs can inject host proxies even when the network is disabled. */
export function privateNetworkArgs(runtime: string) {
  const args = runtime === "podman" ? ["--http-proxy=false"] : [];
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"])
    args.push("--env", name + "=", "--env", name.toLowerCase() + "=");
  return args;
}

/** Only a frozen, networkless preparation can be published. A never-started
 * volume owner holds a read-only reference. It does not capture the setup
 * container's environment, other root filesystem changes, or process state.
 * Lookups share immutable volumes. Eviction can race a copy's creation, which
 * is a cache miss. A copy that already exists has its own volume reference. */
export function preparedCache(
  cli: Cli,
  factoryId: string,
  policy: PreparedPolicy,
  runtime: string,
  workdir: string,
) {
  const enabled = policy.ttlMs > 0 && policy.maxEntries > 0;
  const digest = (key: string) => createHash("sha256").update(key).digest("hex");
  const fresh = (created: number) => {
    const age = Date.now() - created;
    return enabled && created > 0 && age >= 0 && age < policy.ttlMs;
  };

  async function list(signal?: AbortSignal): Promise<Entry[]> {
    const opts = { timeoutMs: 15000, signal };
    const result = await cli(
      ["ps", "-a", "-q", "--no-trunc", "--filter", "label=" + PREPARED + "=" + factoryId],
      opts,
    );
    if (result.exitCode !== 0) throw new Error("Cannot list prepared workspaces");
    const ids = result.stdout
      .toString()
      .trim()
      .split(/\s+/)
      .filter((id) => /^[a-f0-9]{64}$/.test(id));
    if (!ids.length) return [];
    const inspected = await cli(
      [
        "inspect",
        "--format",
        "{{.Name}}|{{.Image}}|{{.State.Status}}|{{json .Config.Labels}}",
        ...ids,
      ],
      opts,
    );
    // A racing eviction can make inspect exit nonzero with partial results.
    return inspected.stdout
      .toString()
      .split("\n")
      .flatMap((line) => parseEntry(line, factoryId))
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  }

  async function cleanup() {
    const seen = new Set<string>();
    const evict: string[] = [];
    for (const entry of await list()) {
      if (fresh(entry.created) && seen.size < policy.maxEntries && !seen.has(entry.key))
        seen.add(entry.key);
      else evict.push(entry.id);
    }
    if (!evict.length) return 0;
    // Never force-remove running containers. Duplicate inserts can race here.
    const removed = await cli(["rm", "--volumes", ...evict], { timeoutMs: 15000 });
    return removed.exitCode === 0 ? evict.length : 0;
  }

  return {
    enabled,
    cleanup,
    async find(key: string, image: string, signal?: AbortSignal) {
      if (!enabled) return;
      const hash = digest(key);
      const match = (await list(signal)).find((item) => item.key === hash && fresh(item.created));
      if (!match) return;
      // A tag can be rebuilt in place. Resolve its current local image identity
      // instead of assuming that matching tag strings imply matching tools.
      const imageId = await cli(["image", "inspect", "--format", "{{.Id}}", image], {
        signal,
        timeoutMs: 15000,
      });
      if (
        imageId.exitCode === 0 &&
        imageId.stdout.toString().trim() === match.image &&
        fresh(match.created) &&
        !signal?.aborted
      )
        return match.id;
      return undefined;
    },
    async save(seed: string, key: string, created: number) {
      if (!fresh(created)) return false;
      // --volumes-from inherits *all* mounts, including image-declared VOLUMEs.
      // Persist only a preparation whose sole mount is our private workdir.
      const current = await cli(
        [
          "inspect",
          "--format",
          "{{.Image}}|{{range .Mounts}}{{.Destination}}:{{.Type}};{{end}}",
          seed,
        ],
        { timeoutMs: 15000 },
      );
      const metadata = current.stdout.toString().trim();
      const image = metadata.split("|")[0]!;
      if (
        current.exitCode ||
        !IMAGE_ID.test(image) ||
        metadata !== image + "|" + workdir + ":volume;"
      )
        return false;
      const name = "af-sbx-" + randomUUID().replaceAll("-", "").slice(0, 16);
      const owner = await cli(
        [
          "create",
          "--name",
          name,
          "--network",
          "none",
          "--pull=never",
          ...privateNetworkArgs(runtime),
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--volumes-from",
          seed + ":ro",
          "--label",
          PREPARED + "=" + factoryId,
          "--label",
          KEY + "=" + digest(key),
          "--label",
          CREATED + "=" + created,
          "--label",
          "agent-factory.private=true",
          "--entrypoint",
          "false",
          image,
        ],
        { timeoutMs: 15000 },
      );
      if (owner.exitCode !== 0) return false;
      await cleanup().catch(() => undefined);
      return true;
    },
  };
}
