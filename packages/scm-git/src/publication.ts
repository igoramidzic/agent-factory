import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  commitShaSchema,
  RepositoryError,
  repositoryRefSchema,
  validateContent,
  type PublicationTransport,
} from "@af/core";
import type { GitScmOptions } from "./git";
import { runGit } from "./run";
import { hostUnreachable, retryRead } from "./retry";

export function gitPublication(
  options: GitScmOptions,
  url: string,
  author: () => Promise<{ name: string; email: string }>,
): PublicationTransport {
  // Ignore inherited push defaults, URL rewrites, filters, signing and hooks.
  // Hosted adapters supply their own narrowly scoped HTTP credentials.
  const env = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    ...options.env,
  };
  const remote = async () => {
    if (options.id === "github" || options.id === "gitlab") {
      const parsed = new URL(url);
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      )
        throw Error("Unsupported transport");
      return parsed.href;
    }
    const path = url.startsWith("file:") ? fileURLToPath(url) : url;
    if (!path.startsWith("/")) throw Error("Local repository required");
    return realpath(path);
  };
  const ref = (branch: string) => "refs/heads/" + repositoryRefSchema.parse(branch);
  const identity = async () => {
    const { name, email } = await author();
    if (/[<>\p{C}]/u.test(name + email) || !name.trim() || !email.trim())
      throw Error("Invalid author");
    return { account: name, identity: name + " <" + email + ">", repository: await remote() };
  };
  return {
    identity,
    async head(branch) {
      const target = ref(branch);
      const destination = await remote();
      const result = await retryRead(async () => {
        const limit = AbortSignal.timeout(30000);
        const read = await runGit(
          options.git ?? "git",
          ["ls-remote", "--refs", "--", destination, target],
          { cwd: "/", env, signal: limit },
        ).catch((error: unknown) => {
          throw limit.aborted ? new RepositoryError("unreachable") : error;
        });
        if (read.exitCode && hostUnreachable(read.stderr)) throw new RepositoryError("unreachable");
        return read;
      });
      if (result.exitCode) throw Error("Cannot inspect remote: " + result.stderr.trim());
      if (!result.stdout.length) return null;
      const [sha, name] = result.stdout.toString().trim().split("\t");
      if (name !== target) throw Error("Invalid remote response");
      return commitShaSchema.parse(sha);
    },
    async build(action, draft, signal, push) {
      const base = commitShaSchema.parse(action.base.sha);
      const data = validateContent(action.base, draft);
      if (
        !data.files.length ||
        data.id !== action.revision ||
        data.digest !== action.digest ||
        (action.sourceHead !== null && action.sourceHead !== base)
      )
        throw Error("Invalid revision");
      const destination = await remote();
      const who = await identity();
      await mkdir(options.dataDir, { recursive: true });
      const cwd = await mkdtemp(join(options.dataDir, "publish-"));
      async function run(args: string[], stdin?: string | Uint8Array) {
        signal.throwIfAborted();
        const result = await runGit(
          options.git ?? "git",
          ["-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", ...args],
          {
            cwd,
            signal,
            stdin,
            env: { ...env, GIT_DIR: cwd, GIT_INDEX_FILE: join(cwd, "index") },
            limit: 4 * 1024 * 1024,
          },
        );
        if (result.exitCode) throw Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
        return result.stdout.toString();
      }
      try {
        await run([
          "init",
          "--bare",
          "-q",
          ...(base.length === 64 ? ["--object-format=sha256"] : []),
        ]);
        await run([
          "fetch",
          "--quiet",
          "--depth=1",
          "--no-recurse-submodules",
          "--no-tags",
          "--",
          destination,
          base,
        ]);
        await run(["read-tree", base]);
        const lines: string[] = [];
        for (const f of data.files) {
          const prior = await run(["--literal-pathspecs", "ls-files", "-s", "-z", "--", f.path]);
          const blob =
            f.before === null
              ? null
              : createHash(base.length === 40 ? "sha1" : "sha256")
                  .update("blob " + Buffer.byteLength(f.before) + "\0")
                  .update(f.before)
                  .digest("hex");
          if (prior !== (blob ? f.mode + " " + blob + " 0\t" + f.path + "\0" : ""))
            throw Error("Base mismatch");
          const after =
            f.after === null
              ? "0 " + "0".repeat(base.length)
              : f.mode +
                " " +
                (await run(["hash-object", "-w", "--stdin"], Buffer.from(f.after))).trim();
          lines.push(after + "\t" + f.path + "\0");
        }
        await run(["update-index", "-z", "--index-info"], lines.join(""));
        const tree = commitShaSchema.parse((await run(["write-tree"])).trim());
        const compare = ["diff-tree", "--no-renames", "-r", "--no-commit-id", base, tree];
        if (
          (await run([...compare, "--name-only", "-z"])) !==
          data.files.map((f) => f.path + "\0").join("")
        )
          throw Error("Unexpected paths");
        const diff = await run([
          ...compare,
          "-p",
          "--text",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
        ]);
        // The random action trailer and original UTC date give retries one exact identity.
        const person =
          who.identity + " " + Math.floor(Date.parse(action.createdAt) / 1000) + " +0000";
        const commit = commitShaSchema.parse(
          (
            await run(
              ["hash-object", "-t", "commit", "-w", "--stdin"],
              `tree ${tree}\nparent ${base}\nauthor ${person}\ncommitter ${person}\n\n${action.message}\n`,
            )
          ).trim(),
        );
        if (push) {
          if (
            options.mode === "read-only" ||
            commit !== action.commit ||
            tree !== action.evidence?.tree ||
            diff !== action.evidence.diff
          )
            throw Error("Preview changed");
          const branch = ref(action.branch);
          await push(commit, tree);
          await run([
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--force-with-lease=" + branch + ":" + (action.sourceHead ?? ""),
            "--",
            destination,
            commit + ":" + branch,
          ]);
        }
        return { commit, tree, diff };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
