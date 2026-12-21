import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCommand, PreparedWorkspaces } from "@af/core";
import { createGitFixture, InMemoryStore } from "@af/core/testing";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createGitScm } from "@af/scm-git";
import { expect, it, onTestFinished, vi } from "vitest";
import { packageRegistry } from "../src/package-registry";
import { mirrorNetwork } from "../src/pnpm-mirror";
import { response } from "./pnpm-mirror-fixture";

const runtime = process.env.AF_TEST_SANDBOX_RUNTIME;
const image = process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm";

it.skipIf(!runtime).each([
  { locked: true, saved: false },
  { locked: false, saved: false },
  { locked: true, saved: true },
])(
  "prepares npm dependencies and reuses them offline (lockfile $locked, saved $saved)",
  async ({ locked, saved }) => {
    const dir = await mkdtemp(join(tmpdir(), "af-npm-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const name = "af-example-dependency";
    const version = "1.0.0";
    const hook = "touch hook-ran && exit 7";
    const manifest = { name, version, scripts: { postinstall: hook } };
    await mkdir(join(dir, "package"));
    await writeFile(join(dir, "package/package.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "package/index.js"), "module.exports = 42;");
    const tarball = execFileSync("tar", ["-czf", "-", "-C", dir, "package"]);
    const path = "/" + name + "/-/" + name + "-" + version + ".tgz";
    const resolved = "https://registry.npmjs.org" + path;
    const integrity = "sha512-" + createHash("sha512").update(tarball).digest("base64");
    const metadata = Buffer.from(
      JSON.stringify({
        name,
        "dist-tags": { latest: version },
        time: { [version]: "2024-01-01T00:00:00Z" },
        versions: { [version]: { ...manifest, dist: { tarball: resolved, integrity } } },
      }),
    );
    const dns = vi.spyOn(mirrorNetwork, "resolve").mockResolvedValue(["93.184.216.34"]);
    const request = vi.spyOn(mirrorNetwork, "request").mockImplementation(async (options) => {
      if (options.path === path) return response(tarball);
      if (options.path === "/" + name) return response(metadata);
      return response(Buffer.alloc(0), 404);
    });
    onTestFinished(() => {
      dns.mockRestore();
      request.mockRestore();
    });

    const root = { name: "app", version, dependencies: { [name]: version } };
    const git = await createGitFixture({
      "package.json": JSON.stringify({
        ...root,
        scripts: { preinstall: hook, test: "node --test" },
      }),
      ...(locked && {
        "package-lock.json": JSON.stringify({
          name: root.name,
          version,
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": { ...root, hasInstallScript: true },
            ["node_modules/" + name]: { version, resolved, integrity, hasInstallScript: true },
          },
        }),
      }),
      "dependency.test.cjs": `
        const assert = require("node:assert/strict");
        const fs = require("node:fs");
        require("node:test")("offline dependency", async () => {
          assert.equal(require("${name}"), 42);
          assert(!fs.existsSync("hook-ran"));
          assert(!fs.existsSync("node_modules/${name}/hook-ran"));
          assert(!Object.values(require("node:os").networkInterfaces()).flat().some(entry => !entry.internal));
          await assert.rejects(fetch("http://127.0.0.1:4873/${name}"));
        });
      `,
    });
    onTestFinished(() => git.cleanup());
    const store = new InMemoryStore();
    const repo = store.addRepo(store.addTla("DEV", "Dev"), "app", git.path, { scmProvider: "git" });
    const scm = createGitScm({ dataDir: dir, mode: "read-only" });
    const cache = new PreparedWorkspaces(1, 60000);
    onTestFinished(() => cache.close());
    const sandboxes = createDockerSandboxProvider({ runtime, image, factoryId: randomUUID() });
    const taskId = randomUUID();
    const environment = saved
      ? {
          id: randomUUID(),
          name: "Node",
          version: 1,
          profile: "node" as const,
          dependencyAccess: "public" as const,
          repositories: [{ tla: "DEV", repo: "app" }],
        }
      : undefined;
    for (const warm of [false, true]) {
      const result = await executeCommand(
        {
          sandboxes,
          image,
          setupTimeoutMs: 30000,
          cache,
          registry: packageRegistry,
          authorize: async () => ({ scm, scope: "owner" }),
        },
        {
          id: randomUUID(),
          taskId,
          environment,
          lease: randomUUID(),
          requesterId: "owner",
          toolCallId: randomUUID(),
          repo,
          revision: { provider: "git", ref: git.branch, sha: git.head },
          operation: { command: "node --test", cwd: ".", timeoutSeconds: 15 },
        },
        async () => {},
        new AbortController().signal,
      );
      expect(result).toMatchObject({ warm, exitCode: 0, actualSha: git.head });
      expect(result.stdout).toContain("offline dependency");
      if (!warm) {
        expect(dns).toHaveBeenCalledWith("registry.npmjs.org", expect.any(AbortSignal));
        expect(request.mock.calls.map(([options]) => options.path)).toContain(path);
        request.mockClear();
        dns.mockClear();
      } else {
        expect(dns).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
      }
    }
  },
  90000,
);
