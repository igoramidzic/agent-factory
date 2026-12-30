import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createProcessSandboxProvider, type ProcessSandboxOptions } from "../src";

const posix = process.platform !== "win32";

describe.skipIf(!posix)("process sandbox", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "af-sbx-unit-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  /** A sandbox that is gone when its test ends. */
  async function box(options: ProcessSandboxOptions = {}) {
    const sandbox = await createProcessSandboxProvider({ root, ...options }).create({});
    onTestFinished(() => sandbox.destroy());
    return sandbox;
  }

  it("runs commands in a directory of its own, without the worker's environment", async () => {
    vi.stubEnv("AF_WORKER_SECRET", "leak");
    const sandbox = await box({ env: { AF_EVERYWHERE: "yes" } });
    const result = await sandbox.exec(
      'pwd; ls -A | wc -l | tr -d " "; echo "[$AF_WORKER_SECRET][$AF_EVERYWHERE][$ONCE]"',
      { env: { ONCE: "1" } },
    );
    expect(result.stdout).toBe(`${sandbox.workdir}\n0\n[][yes][1]\n`);
    expect(result.exitCode).toBe(0);
  });

  it("keeps what the machine's image put on PATH", async () => {
    const bin = join(root, "bin");
    const sandbox = await box();
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    expect((await sandbox.exec('echo "$PATH"')).stdout.startsWith(`${bin}:`)).toBe(true);
  });

  it("rejects invalid environment keys before launching commands", async () => {
    const env = { "BAD=NAME": "value" };
    expect(() => createProcessSandboxProvider({ root, env })).toThrow(/Invalid environment/);
    const sandbox = await box();
    await expect(sandbox.exec("true", { env })).rejects.toThrow(/Invalid environment/);
  });

  it("keeps the stdout and stderr tails independently when output is capped", async () => {
    const sandbox = await box({ maxOutputBytes: 4 });
    const result = await sandbox.exec("cat; printf warning >&2", { stdin: "message" });
    expect(result).toMatchObject({ stdout: "sage", stderr: "ning", exitCode: 0 });
  });

  it("stops background work while retaining the workspace", async () => {
    const sandbox = await box();
    const result = await sandbox.exec(
      "echo kept > file; sleep 30 </dev/null >/dev/null 2>&1 & echo $!",
    );
    const pid = Number(result.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, 0);
    sandbox.quiesce!();
    // One that was killed can stay listed as a zombie where nothing collects it.
    await expect
      .poll(async () => (await sandbox.exec(`ps -p ${pid} -o stat=`)).stdout.trim())
      .toMatch(/^$|^Z/);
    expect((await sandbox.exec("cat file")).stdout.trim()).toBe("kept");
  });

  it("kills the whole process group on timeout", async () => {
    const sandbox = await box();
    const started = Date.now();
    const result = await sandbox.exec("(sleep 300 &); echo started; sleep 300", { timeoutMs: 500 });
    expect(result).toMatchObject({ timedOut: true, exitCode: 124 });
    expect(result.stdout).toContain("started");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("reads files relative to the workdir and names a missing one", async () => {
    const sandbox = await box();
    await sandbox.exec("mkdir a && cat > a/b.txt", { stdin: "héllo" });
    expect(Buffer.from(await sandbox.readFile("a/b.txt")).toString()).toBe("héllo");
    await expect(sandbox.readFile("nope.txt")).rejects.toThrow(
      `Cannot read ${sandbox.workdir}/nope.txt`,
    );
  });

  it("removes an incomplete sandbox when setup cannot copy a required file", async () => {
    const provider = createProcessSandboxProvider({
      root,
      files: [{ source: join(root, "missing"), target: join(root, "config") }],
    });
    await expect(provider.create({})).rejects.toThrow(/Could not create sandbox/);
    expect(readdirSync(root)).toEqual([]);
  });

  it("copies the configured files into place", async () => {
    const source = join(root, "settings.json");
    const target = join(root, "home", "agent", "settings.json");
    writeFileSync(source, "{}");
    await box({ root: join(root, "boxes"), files: [{ source, target }] });
    expect(existsSync(target)).toBe(true);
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

  it("sweeps broken metadata but keeps known live owners and unrelated files", async () => {
    const provider = createProcessSandboxProvider({ root });
    const interrupted = await provider.create({});
    writeFileSync(join(root, interrupted.id, "meta.json"), "{");
    writeFileSync(join(root, "af-sbx-unrelated"), "keep");
    const owned = await provider.create({});
    writeFileSync(
      join(root, owned.id, "meta.json"),
      JSON.stringify({ labels: { owner: "alive" } }),
    );
    const removed = await provider.cleanup(60_000, (labels) =>
      labels.owner === "alive" ? false : undefined,
    );
    expect(removed).toBe(1);
    expect(existsSync(interrupted.workdir)).toBe(false);
    expect(existsSync(owned.workdir)).toBe(true);
    expect(existsSync(join(root, "af-sbx-unrelated"))).toBe(true);
  });
});
