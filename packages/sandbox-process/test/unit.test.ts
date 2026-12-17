import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProcessSandboxProvider } from "../src";

const posix = process.platform !== "win32";

describe.skipIf(!posix)("process sandbox", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "af-sbx-unit-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("runs commands in a directory of its own, without the worker's environment", async () => {
    process.env.AF_WORKER_SECRET = "leak";
    const provider = createProcessSandboxProvider({ root, env: { AF_EVERYWHERE: "yes" } });
    const sandbox = await provider.create({});
    try {
      const result = await sandbox.exec(
        'pwd; ls -A | wc -l | tr -d " "; echo "[$AF_WORKER_SECRET][$AF_EVERYWHERE][$ONCE]"',
        { env: { ONCE: "1" } },
      );
      expect(result.stdout).toBe(`${sandbox.workdir}\n0\n[][yes][1]\n`);
      expect(result.exitCode).toBe(0);
    } finally {
      delete process.env.AF_WORKER_SECRET;
      await sandbox.destroy();
    }
  });

  it("keeps what the machine's image put on PATH", async () => {
    const bin = join(root, "bin");
    const sandbox = await createProcessSandboxProvider({ root }).create({});
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    try {
      expect((await sandbox.exec('echo "$PATH"')).stdout.startsWith(`${bin}:`)).toBe(true);
    } finally {
      process.env.PATH = before;
      await sandbox.destroy();
    }
  });

  it("stops background work while retaining the workspace", async () => {
    const sandbox = await createProcessSandboxProvider({ root }).create({});
    try {
      const result = await sandbox.exec(
        "echo kept > file; sleep 30 </dev/null >/dev/null 2>&1 & echo $!",
      );
      const pid = Number(result.stdout.trim());
      expect(pid).toBeGreaterThan(0);
      process.kill(pid, 0);
      sandbox.quiesce!();
      await expect
        .poll(() => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      expect((await sandbox.exec("cat file")).stdout.trim()).toBe("kept");
    } finally {
      await sandbox.destroy();
    }
  });

  it("kills the whole process group on timeout", async () => {
    const sandbox = await createProcessSandboxProvider({ root }).create({});
    try {
      const started = Date.now();
      const result = await sandbox.exec("(sleep 300 &); echo started; sleep 300", {
        timeoutMs: 500,
      });
      expect(result).toMatchObject({ timedOut: true, exitCode: 124 });
      expect(result.stdout).toContain("started");
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      await sandbox.destroy();
    }
  });

  it("reads and writes files, relative to the workdir or absolute", async () => {
    const sandbox = await createProcessSandboxProvider({ root }).create({});
    try {
      await sandbox.writeFile("a/b.txt", "héllo");
      expect(Buffer.from(await sandbox.readFile("a/b.txt")).toString()).toBe("héllo");
      expect((await sandbox.exec("cat a/b.txt")).stdout).toBe("héllo");
      await expect(sandbox.readFile("nope.txt")).rejects.toThrow(
        `Cannot read ${sandbox.workdir}/nope.txt`,
      );
    } finally {
      await sandbox.destroy();
    }
  });

  it("copies the configured files into place", async () => {
    const source = join(root, "settings.json");
    const target = join(root, "home", "agent", "settings.json");
    writeFileSync(source, "{}");
    const sandbox = await createProcessSandboxProvider({
      root: join(root, "boxes"),
      files: [{ source, target }],
    }).create({});
    expect(existsSync(target)).toBe(true);
    await sandbox.destroy();
  });

  it("destroys idempotently, and sweeps by age and by owner", async () => {
    const provider = createProcessSandboxProvider({ root });
    const gone = await provider.create({});
    await gone.destroy();
    await gone.destroy();
    expect(existsSync(gone.workdir)).toBe(false);

    const kept = await provider.create({ labels: { owner: "alive" } });
    const orphan = await provider.create({ labels: { owner: "dead" } });
    expect(await provider.cleanup(60 * 60_000)).toBe(0);
    // In use: it stays, however old.
    expect(await provider.cleanup(0, () => false)).toBe(0);
    expect(await provider.cleanup(60 * 60_000, (labels) => labels["owner"] === "dead")).toBe(1);
    expect(existsSync(orphan.workdir)).toBe(false);
    expect((await kept.exec("echo alive")).stdout).toBe("alive\n");
    expect(await provider.cleanup(0)).toBe(1);
  });
});
