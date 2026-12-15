/**
 * Which environment a repository's commands run in. The repository says, in the
 * files real repositories already have; the factory does not keep a list.
 *
 * In order:
 *   1. the catalog (`sandboxImage` on the repo or TLA): the operator's override;
 *   2. `.agent-factory.yml`: `image:`;
 *   3. a dev container (`.devcontainer/devcontainer.json`): its image;
 *   4. the default image, where version files (rust-toolchain.toml, .nvmrc,
 *      .python-version, global.json, .tool-versions, mise.toml, ...) are honoured by
 *      the setup commands in `verify.ts`.
 *
 * A Dockerfile is not built; the task log says so.
 *
 * Everything is read from the base commit, like the checks: a change cannot pick
 * the environment it is judged in.
 */

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Sandbox } from "../ports/sandbox";
import { shellQuote } from "./shell";

export const environmentPlanSchema = z.object({
  source: z.enum(["catalog", "repo-file", "devcontainer", "default"]),
  /** A ready image to run in. */
  image: z.string().optional(),
  /** Things the requester should know, e.g. a declaration that was ignored. */
  notes: z.array(z.string()),
});
export type EnvironmentPlan = z.infer<typeof environmentPlanSchema>;

const repoFileSchema = z.object({
  image: z.string().min(1).optional(),
  dockerfile: z.string().min(1).optional(),
});

const devcontainerSchema = z.object({
  image: z.string().min(1).optional(),
  dockerFile: z.string().min(1).optional(),
  build: z.object({ dockerfile: z.string().min(1).optional() }).optional(),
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

const notBuilt = (dockerfile: string) =>
  `${dockerfile} is not built here; ignoring it. Name an image in .agent-factory.yml to choose the environment.`;

/** Read the repository's own declaration from the checkout in `sandbox`. */
export async function resolveEnvironment(sandbox: Sandbox): Promise<EnvironmentPlan> {
  const notes: string[] = [];

  const rawRepoFile = await readText(sandbox, ".agent-factory.yml");
  if (rawRepoFile !== null) {
    let parsed: z.infer<typeof repoFileSchema> | null = null;
    try {
      const result = repoFileSchema.safeParse(parseYaml(rawRepoFile));
      if (result.success) parsed = result.data;
      else notes.push(".agent-factory.yml: image must be text.");
    } catch {
      notes.push(".agent-factory.yml is not valid YAML.");
    }
    if (parsed?.image) return { source: "repo-file", image: parsed.image, notes };
    if (parsed?.dockerfile) notes.push(`.agent-factory.yml: ${notBuilt(parsed.dockerfile)}`);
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
        `${file} relies on dev container features, which are not applied; ignoring it. Name an image in .agent-factory.yml to choose the environment.`,
      );
      break;
    }
    const dockerfile = config.build?.dockerfile ?? config.dockerFile;
    if (dockerfile) {
      notes.push(`${file}: ${notBuilt(dockerfile)}`);
      break;
    }
    if (config.image) return { source: "devcontainer", image: config.image, notes };
    break;
  }

  return { source: "default", notes };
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
