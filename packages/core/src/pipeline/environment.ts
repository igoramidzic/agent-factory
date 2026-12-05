/**
 * Which environment a repository's commands run in. The repository says, in the
 * files real repositories already have; the factory does not keep a list.
 *
 * In order:
 *   1. the catalog (`sandboxImage` on the repo or TLA): the operator's override;
 *   2. `.agent-factory.yml`: `image:` or `dockerfile:`;
 *   3. a dev container (`.devcontainer/devcontainer.json`): its image or Dockerfile;
 *   4. the default image, where version files (rust-toolchain.toml, .nvmrc,
 *      .python-version, global.json, .tool-versions, mise.toml, ...) are honoured by
 *      the setup commands in `verify.ts`.
 *
 * Everything is read from the base commit, like the checks: a change cannot pick
 * the environment it is judged in.
 */

import { createHash } from "node:crypto";
import { posix as path } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Sandbox, SandboxImageStore } from "../ports/sandbox";
import { shellQuote, tail } from "./shell";

export const environmentPlanSchema = z.object({
  source: z.enum(["catalog", "repo-file", "devcontainer", "default"]),
  /** A ready image to run in. */
  image: z.string().optional(),
  /** A Dockerfile in the repository to build and run in. Paths are relative to the root. */
  build: z
    .object({
      dockerfile: z.string(),
      context: z.string(),
      /** Identifies the built image: changes when the Dockerfile or its context does. */
      key: z.string(),
    })
    .optional(),
  /** Things the requester should know, e.g. a declaration that was ignored. */
  notes: z.array(z.string()),
});
export type EnvironmentPlan = z.infer<typeof environmentPlanSchema>;

const repoFileSchema = z.object({
  image: z.string().min(1).optional(),
  dockerfile: z.string().min(1).optional(),
  context: z.string().min(1).optional(),
});

const devcontainerSchema = z.object({
  image: z.string().min(1).optional(),
  dockerFile: z.string().min(1).optional(),
  build: z
    .object({ dockerfile: z.string().min(1).optional(), context: z.string().min(1).optional() })
    .optional(),
  dockerComposeFile: z.unknown().optional(),
  features: z.record(z.string(), z.unknown()).optional(),
});

const DEVCONTAINER_FILES = [".devcontainer/devcontainer.json", ".devcontainer.json"];

async function readText(sandbox: Sandbox, file: string): Promise<string | null> {
  if ((await sandbox.exec(`test -f ${shellQuote(file)}`)).exitCode !== 0) return null;
  return new TextDecoder().decode(await sandbox.readFile(file));
}

/** JSON with comments and trailing commas, as dev container files are written. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += char;
    }
  }
  // A comma followed only by whitespace and a closing bracket. Strings were copied
  // verbatim above, so check that the comma is not inside one.
  let result = "";
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const char = out[i]!;
    if (inString) {
      result += char;
      if (char === "\\") result += out[++i] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === "," && /^\s*[}\]]/.test(out.slice(i + 1))) continue;
    result += char;
  }
  return JSON.parse(result);
}

/** A path inside the repository, normalised; null if it points outside it. */
function inRepo(base: string, relative: string): string | null {
  const joined = path.normalize(path.join(base, relative));
  if (path.isAbsolute(joined) || joined === ".." || joined.startsWith("../")) return null;
  return joined === "" ? "." : joined;
}

async function buildPlan(
  sandbox: Sandbox,
  dockerfile: string,
  context: string,
): Promise<{ dockerfile: string; context: string; key: string } | string> {
  if ((await sandbox.exec(`test -f ${shellQuote(dockerfile)}`)).exitCode !== 0) {
    return `${dockerfile} does not exist`;
  }
  // The committed content, not the working tree: tree hashes change exactly when a
  // file under the context (or the Dockerfile) changes.
  const spec = context === "." ? "HEAD^{tree}" : `HEAD:${context}`;
  const hashes = await sandbox.exec(
    `git rev-parse ${shellQuote(spec)} ${shellQuote(`HEAD:${dockerfile}`)}`,
  );
  if (hashes.exitCode !== 0) {
    return `${dockerfile} or its build context ${context} is not committed`;
  }
  const key = createHash("sha256")
    .update(JSON.stringify([dockerfile, context, hashes.stdout.trim().split(/\s+/)]))
    .digest("hex")
    .slice(0, 32);
  return { dockerfile, context, key };
}

/** Read the repository's own declaration from the checkout in `sandbox`. */
export async function resolveEnvironment(sandbox: Sandbox): Promise<EnvironmentPlan> {
  const notes: string[] = [];

  const rawRepoFile = await readText(sandbox, ".agent-factory.yml");
  if (rawRepoFile !== null) {
    let parsed: z.infer<typeof repoFileSchema> | null = null;
    try {
      const result = repoFileSchema.safeParse(parseYaml(rawRepoFile));
      if (result.success) parsed = result.data;
      else notes.push(".agent-factory.yml: image, dockerfile and context must be text.");
    } catch {
      notes.push(".agent-factory.yml is not valid YAML.");
    }
    if (parsed?.image && parsed.dockerfile) {
      notes.push(".agent-factory.yml names both image and dockerfile; using image.");
    }
    if (parsed?.image) return { source: "repo-file", image: parsed.image, notes };
    if (parsed?.dockerfile) {
      const dockerfile = inRepo(".", parsed.dockerfile);
      const context = dockerfile && inRepo(".", parsed.context ?? path.dirname(dockerfile));
      if (!dockerfile || !context) {
        notes.push(".agent-factory.yml: dockerfile and context must be inside the repository.");
      } else {
        const build = await buildPlan(sandbox, dockerfile, context);
        if (typeof build !== "string") return { source: "repo-file", build, notes };
        notes.push(`.agent-factory.yml: ${build}.`);
      }
    }
  }

  for (const file of DEVCONTAINER_FILES) {
    const raw = await readText(sandbox, file);
    if (raw === null) continue;
    let config: z.infer<typeof devcontainerSchema>;
    try {
      config = devcontainerSchema.parse(parseJsonc(raw));
    } catch {
      notes.push(`${file} could not be read; ignoring it.`);
      break;
    }
    if (config.dockerComposeFile !== undefined) {
      notes.push(`${file} uses Docker Compose, which is not supported; ignoring it.`);
      break;
    }
    if (config.features && Object.keys(config.features).length > 0) {
      // Features add toolchains on top of the image. Without them the image alone
      // would be an incomplete environment, so it is better not to use it.
      notes.push(
        `${file} relies on dev container features, which are not applied; ignoring it. Name an image or a Dockerfile in .agent-factory.yml to choose the environment.`,
      );
      break;
    }
    const base = path.dirname(file);
    const relative = config.build?.dockerfile ?? config.dockerFile;
    if (relative) {
      const dockerfile = inRepo(base, relative);
      const context = inRepo(base, config.build?.context ?? ".");
      if (!dockerfile || !context) {
        notes.push(`${file}: the Dockerfile and its context must be inside the repository.`);
        break;
      }
      const build = await buildPlan(sandbox, dockerfile, context);
      if (typeof build !== "string") return { source: "devcontainer", build, notes };
      notes.push(`${file}: ${build}.`);
      break;
    }
    if (config.image) return { source: "devcontainer", image: config.image, notes };
    break;
  }

  return { source: "default", notes };
}

export class ImageBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageBuildError";
  }
}

/**
 * Build the repository's Dockerfile inside `sandbox` (which must have BuildKit, as
 * the default image does) and push it to the provider's image store. Returns the
 * reference to run. The sandbox has seen push credentials afterwards, so the caller
 * destroys it rather than handing it to an agent.
 */
export async function buildEnvironmentImage(
  sandbox: Sandbox,
  images: SandboxImageStore,
  build: NonNullable<EnvironmentPlan["build"]>,
  timeoutMs: number,
): Promise<string> {
  if ((await sandbox.exec("command -v buildkitd buildctl")).exitCode !== 0) {
    throw new ImageBuildError("this sandbox image has no BuildKit to build a Dockerfile with");
  }
  const target = await images.pushTarget(build.key);
  const auth = Buffer.from(`${target.username}:${target.password}`).toString("base64");
  const dockerConfig = JSON.stringify({ auths: { [target.registry]: { auth } } });
  // Build steps run in containers of their own and cannot read this file; it exists
  // only for the length of the command, and arrives on stdin, never on a command line.
  const script = [
    "set -u",
    "umask 077",
    'state="$(mktemp -d /tmp/af-build.XXXXXX)"',
    'trap \'kill "$daemon" 2>/dev/null; rm -rf "$state"\' EXIT',
    'cat > "$state/config.json"',
    'buildkitd --root "$state/root" --addr "unix://$state/buildkitd.sock" > "$state/buildkitd.log" 2>&1 &',
    "daemon=$!",
    'export BUILDKIT_HOST="unix://$state/buildkitd.sock" DOCKER_CONFIG="$state"',
    "for attempt in $(seq 1 60); do buildctl debug workers >/dev/null 2>&1 && break; sleep 0.5; done",
    'buildctl debug workers >/dev/null 2>&1 || { echo "BuildKit did not start:" >&2; tail -20 "$state/buildkitd.log" >&2; exit 70; }',
    [
      "buildctl build --frontend dockerfile.v0 --progress plain",
      `--local context=${shellQuote(build.context)}`,
      `--local dockerfile=${shellQuote(path.dirname(build.dockerfile))}`,
      `--opt filename=${shellQuote(path.basename(build.dockerfile))}`,
      `--output type=image,name=${shellQuote(target.ref)},push=true`,
    ].join(" "),
  ].join("\n");
  const result = await sandbox.exec(script, { stdin: dockerConfig, timeoutMs });
  if (result.exitCode !== 0) {
    const reason = result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`;
    throw new ImageBuildError(
      `building ${build.dockerfile} ${reason}:\n${tail(`${result.stdout}\n${result.stderr}`.trim(), 3000)}`,
    );
  }
  return target.ref;
}

/**
 * The pipeline drives the workspace with git. Images built for a language often
 * lack it, so install it with whatever package manager the image has.
 */
export async function ensureGit(sandbox: Sandbox): Promise<boolean> {
  const install = [
    "command -v git >/dev/null 2>&1 && exit 0",
    'if [ "$(id -u)" != 0 ]; then exit 1; fi',
    "export DEBIAN_FRONTEND=noninteractive",
    "if command -v apt-get >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq --no-install-recommends git ca-certificates",
    "elif command -v apk >/dev/null 2>&1; then apk add --no-cache git",
    "elif command -v dnf >/dev/null 2>&1; then dnf install -y -q git",
    "elif command -v microdnf >/dev/null 2>&1; then microdnf install -y git",
    "elif command -v yum >/dev/null 2>&1; then yum install -y -q git",
    "elif command -v zypper >/dev/null 2>&1; then zypper -n install git",
    "elif command -v pacman >/dev/null 2>&1; then pacman -Sy --noconfirm git",
    "fi >/dev/null 2>&1",
    "command -v git >/dev/null 2>&1",
  ].join("\n");
  return (await sandbox.exec(install, { cwd: "/", timeoutMs: 5 * 60_000 })).exitCode === 0;
}
