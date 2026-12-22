import { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildLike, SpawnFn } from "@af/sandbox-docker";
import { CLOUD_RUN_SANDBOX_BIN, createCloudRunSandboxProvider } from "../src";

interface Call {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdin: Buffer[];
}

class FakeChild extends EventEmitter implements ChildLike {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed: NodeJS.Signals[] = [];
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.killed.push(signal);
    this.finish(137);
    return true;
  }
  finish(code: number, out = "", err = ""): void {
    if (out) this.stdout.write(out);
    if (err) this.stderr.write(err);
    setImmediate(() => this.emit("close", code));
  }
}

/** A scripted CLI: `script` decides how each call ends. Default: a clean empty exit. */
function harness(initial: (call: Call, child: FakeChild) => void = (_c, child) => child.finish(0)) {
  let script = initial;
  const calls: Call[] = [];
  const children: FakeChild[] = [];
  const spawn: SpawnFn = (command, args, env) => {
    const child = new FakeChild();
    const call: Call = { command, args: [...args], env, stdin: [] };
    child.stdin.on("data", (chunk: Buffer) => call.stdin.push(chunk));
    calls.push(call);
    children.push(child);
    setImmediate(() => script(call, child));
    return child;
  };
  return {
    spawn,
    calls,
    children,
    setScript(next: typeof initial) {
      script = next;
    },
  };
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "af-cr-unit-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const records = () => (existsSync(root) ? readdirSync(root) : []);
const is = (call: Call, marker: string) => call.args.includes(marker);

describe("create", () => {
  it("starts an idle template sandbox without network and records it", async () => {
    const { spawn, calls } = harness();
    const provider = createCloudRunSandboxProvider({ template: "workspace", root, spawn });
    expect(provider).toMatchObject({ id: "cloud-run", ignoresImages: true });
    const sandbox = await provider.create({ image: "ignored:1", labels: { task: "t1" } });

    expect(calls[0]?.command).toBe(CLOUD_RUN_SANDBOX_BIN);
    const args = calls[0]?.args ?? [];
    expect(args).toEqual([
      "run",
      "--detach",
      "--stdin=false",
      "--template=workspace",
      "--write",
      "--workdir=/",
      sandbox.id,
      "--",
      "/bin/sh",
      "-c",
      expect.stringContaining("sleep"),
    ]);
    expect(sandbox.id).toMatch(/^af-sbx-[0-9a-f]{16}$/);
    expect(sandbox.workdir).toBe("/workspace");
    expect(args.join(" ")).not.toContain("ignored:1");
    // Then the workdir is made, inside the sandbox.
    expect(calls[1]?.args.slice(0, 5)).toEqual([
      "exec",
      "--stdin=false",
      "--workdir=/",
      sandbox.id,
      "--",
    ]);
    expect(calls[1]?.args.slice(-3)).toEqual(["af-prepare", "/workspace", "/tmp/af-workspace"]);
    const saved = JSON.parse(readFileSync(join(root, `${sandbox.id}.json`), "utf8")) as {
      createdAt: number;
      labels: Record<string, string>;
    };
    expect(saved.labels).toEqual({ task: "t1" });
    expect(Date.now() - saved.createdAt).toBeLessThan(60_000);
  });

  it("starts the template declared for the image a chat asks for", async () => {
    const { spawn, calls } = harness();
    const provider = createCloudRunSandboxProvider({
      template: "universal",
      templates: { "registry.example/python:3.13": "python" },
      root,
      spawn,
    });
    expect(provider.ignoresImages).toBe(false);
    await provider.create({ image: "registry.example/python:3.13" });
    await provider.create({ image: "registry.example/unlisted:1" });
    await provider.create({});
    const started = calls.filter((call) => call.args[0] === "run").map((call) => call.args[3]);
    expect(started).toEqual(["--template=python", "--template=universal", "--template=universal"]);
    expect(() =>
      createCloudRunSandboxProvider({ template: "t", templates: { img: "--x" }, root, spawn }),
    ).toThrow(/Invalid sandbox template name "--x"/);
  });

  it("allows outbound network only when configured", async () => {
    const { spawn, calls } = harness();
    await createCloudRunSandboxProvider({ template: "t", egress: true, root, spawn }).create({});
    expect(calls[0]?.args).toContain("--allow-egress");
  });

  it("rejects a template or environment name that could become a flag", () => {
    const { spawn } = harness();
    expect(() => createCloudRunSandboxProvider({ template: "--rootfs=/", root, spawn })).toThrow(
      /Invalid sandbox template/,
    );
    expect(() =>
      createCloudRunSandboxProvider({ template: "t", root, spawn, env: { "A=B": "x" } }),
    ).toThrow(/Invalid environment/);
  });

  it("says how to enable the launcher when the CLI is absent, and keeps no record", async () => {
    const spawn: SpawnFn = () => {
      const child = new FakeChild();
      setImmediate(() => child.emit("error", new Error("spawn ENOENT")));
      return child;
    };
    const provider = createCloudRunSandboxProvider({ template: "t", root, spawn });
    await expect(provider.create({})).rejects.toThrow(/sandbox launcher/);
    expect(records()).toEqual([]);
  });

  it("surfaces the CLI's error and removes what a failed start left", async () => {
    const { spawn, calls } = harness((call, child) =>
      call.args[0] === "run" ? child.finish(1, "", "template not found") : child.finish(1),
    );
    const provider = createCloudRunSandboxProvider({ template: "t", root, spawn });
    await expect(provider.create({})).rejects.toThrow(/sandbox run failed.*template not found/);
    expect(calls.map((call) => call.args[0])).toEqual(["run", "delete", "exec"]);
    expect(records()).toEqual([]);
  });

  it("keeps the sandbox running with a program of its own, not the image's", async () => {
    const { spawn, calls } = harness();
    await createCloudRunSandboxProvider({ template: "t", root, spawn }).create({});
    const { args } = calls[0]!;
    const end = args.indexOf("--");
    expect(args[end - 1]).toMatch(/^af-sbx-/);
    expect(args.slice(end + 1).join(" ")).toContain("sleep");
  });

  it("waits for a sandbox that does not take commands yet", async () => {
    let tries = 0;
    const { spawn, calls } = harness((call, child) =>
      is(call, "af-prepare") && ++tries < 3
        ? child.finish(128, "", "FetchSpec failed: loading container: file does not exist")
        : child.finish(0),
    );
    await createCloudRunSandboxProvider({ template: "t", root, spawn }).create({});
    expect(tries).toBe(3);
    expect(calls.filter((call) => call.args[0] === "run")).toHaveLength(1);
  });

  it("reports each step of a start, and every way a box failed", async () => {
    let tries = 0;
    const { spawn } = harness((call, child) => {
      if (!is(call, "af-prepare")) return child.finish(0);
      if (++tries === 1) return child.finish(1, "", "exec was cut off");
      child.finish(128, "", "loading container: file does not exist");
    });
    const provider = createCloudRunSandboxProvider({ template: "t", root, spawn, readyMs: 300 });
    const onStep = vi.fn();
    await expect(provider.create({ onStep })).rejects.toThrow();
    expect(onStep.mock.calls).toMatchObject([
      [{ step: "start", template: "t", exitCode: 0 }],
      [
        {
          step: "prepare",
          exitCode: 128,
          tookCommands: false,
          output: "loading container: file does not exist",
          firstOutput: "exec was cut off",
        },
      ],
    ]);
    const { tries: count } = onStep.mock.calls[1]![0] as { tries: number };
    expect(count).toBe(tries);
  });

  it("gives up on a sandbox that never takes commands", async () => {
    const { spawn, calls } = harness((call, child) =>
      is(call, "af-prepare")
        ? child.finish(128, "", "loading container: file does not exist")
        : child.finish(0),
    );
    const provider = createCloudRunSandboxProvider({ template: "t", root, spawn, readyMs: 300 });
    await expect(provider.create({})).rejects.toThrow(/did not become ready.*does not exist/);
    expect(calls.some((call) => call.args[0] === "delete")).toBe(true);
  });

  it("removes the sandbox when its workdir cannot be prepared", async () => {
    const { spawn, calls } = harness((call, child) =>
      is(call, "af-prepare") ? child.finish(1, "af-ready\n", "Permission denied") : child.finish(0),
    );
    const provider = createCloudRunSandboxProvider({ template: "t", root, spawn });
    await expect(provider.create({})).rejects.toThrow(/Could not prepare.*Permission denied/);
    expect(calls.at(-1)?.args.slice(0, 2)).toEqual(["delete", "--force"]);
    expect(records()).toEqual([]);
  });
});

async function newSandbox(
  script?: Parameters<typeof harness>[0],
  extra: { maxOutputBytes?: number; env?: Record<string, string> } = {},
) {
  const h = harness();
  const provider = createCloudRunSandboxProvider({
    template: "workspace",
    root,
    spawn: h.spawn,
    ...extra,
  });
  const sandbox = await provider.create({});
  h.calls.length = 0;
  h.children.length = 0;
  if (script) h.setScript(script);
  return { ...h, provider, sandbox };
}

describe("exec", () => {
  it("passes env by name only, and the command and directory as arguments", async () => {
    const { sandbox, calls } = await newSandbox((_call, child) => child.finish(0, "ok"), {
      env: { EVERYWHERE: "yes" },
    });
    const result = await sandbox.exec("echo hi", {
      cwd: "sub/dir",
      env: { TOKEN: "s3cr3t-value" },
      stdin: "input",
    });
    expect(result).toEqual({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false });
    expect(calls).toHaveLength(1);
    const args = calls[0]?.args ?? [];
    expect(args.slice(0, 8)).toEqual([
      "exec",
      "--workdir=/",
      "--env",
      "EVERYWHERE",
      "--env",
      "TOKEN",
      sandbox.id,
      "--",
    ]);
    expect(args.slice(8, 10)).toEqual(["/bin/bash", "-c"]);
    expect(args.slice(-2)).toEqual(["/workspace/sub/dir", "echo hi"]);
    expect(args.join("\0")).not.toContain("s3cr3t-value");
    expect(calls[0]?.env).toMatchObject({ TOKEN: "s3cr3t-value", EVERYWHERE: "yes" });
    expect(Buffer.concat(calls[0]?.stdin ?? []).toString()).toBe("input");
  });

  it("rejects invalid env names rather than building a bad argv", async () => {
    const { sandbox, calls } = await newSandbox();
    await expect(sandbox.exec("true", { env: { "A=B": "x" } })).rejects.toThrow(
      /Invalid environment/,
    );
    expect(calls).toHaveLength(0);
  });

  it("fetches the command's own exit status, which the CLI reports only as 1", async () => {
    const { sandbox, calls } = await newSandbox((call, child) =>
      is(call, "af-status") ? child.finish(0, "127\n") : child.finish(1, "", "not found"),
    );
    expect(await sandbox.exec("nope")).toEqual({
      exitCode: 127,
      stdout: "",
      stderr: "not found",
      timedOut: false,
    });
    const exec = calls.find((call) => is(call, "af-exec"));
    const status = calls.find((call) => is(call, "af-status"));
    // The same status file the wrapper was told to write.
    expect(status?.args.at(-1)).toBe(exec?.args.at(-3));
    expect(status?.args).toContain("--stdin=false");
  });

  it("reports an unknown outcome when the CLI failed and left no status", async () => {
    const { sandbox } = await newSandbox((_call, child) => child.finish(1, "", "no such sandbox"));
    expect(await sandbox.exec("ls")).toMatchObject({ exitCode: 125, stderr: "no such sandbox" });
  });

  it("caps output at maxOutputBytes, keeping the tail", async () => {
    const { sandbox } = await newSandbox(
      (_call, child) => {
        child.stdout.write("0123456789");
        child.finish(0, "abcdefghij", "xxxxxEND");
      },
      { maxOutputBytes: 8 },
    );
    expect(await sandbox.exec("noisy")).toMatchObject({ stdout: "cdefghij", stderr: "xxxxxEND" });
  });

  it("on timeout kills the tree inside the sandbox and reads no status", async () => {
    const { sandbox, calls, children } = await newSandbox((call, child) => {
      if (is(call, "af-kill")) {
        child.finish(0);
        children[0]?.finish(1);
      } else if (is(call, "af-exec")) child.stdout.write("partial");
    });
    const result = await sandbox.exec("sleep 100", { timeoutMs: 20 });
    expect(result).toMatchObject({ timedOut: true, exitCode: 124, stdout: "partial" });
    const exec = calls.find((call) => is(call, "af-exec"));
    const kill = calls.find((call) => is(call, "af-kill"));
    expect(kill?.args.at(-1)).toBe(exec?.args.at(-4)); // the same pid file
    expect(calls.some((call) => is(call, "af-status"))).toBe(false);
  });

  it("returns early without calling the CLI when the signal is already aborted", async () => {
    const { sandbox, calls } = await newSandbox();
    const result = await sandbox.exec("x", { signal: AbortSignal.abort() });
    expect(result).toMatchObject({ exitCode: 130, timedOut: false });
    expect(calls).toHaveLength(0);
  });
});

describe("files", () => {
  it("readFile resolves relative paths and throws when missing", async () => {
    const { sandbox, calls } = await newSandbox((call, child) =>
      is(call, "/workspace/gone")
        ? child.finish(1, "", "cat: No such file")
        : child.finish(0, "data"),
    );
    expect(Buffer.from(await sandbox.readFile("a/b.txt")).toString()).toBe("data");
    expect(calls[0]?.args.slice(-3)).toEqual(["/bin/cat", "--", "/workspace/a/b.txt"]);
    await expect(sandbox.readFile("gone")).rejects.toThrow(
      /Cannot read \/workspace\/gone.*No such file/,
    );
  });

  it("writeFile streams bytes through stdin", async () => {
    const { sandbox, calls } = await newSandbox();
    await sandbox.writeFile("/tmp/x/y.bin", new Uint8Array([0, 255, 10]));
    expect(Buffer.concat(calls[0]?.stdin ?? [])).toEqual(Buffer.from([0, 255, 10]));
    expect(calls[0]?.args.at(-1)).toBe("/tmp/x/y.bin");
    expect(calls[0]?.args).not.toContain("--stdin=false");
  });

  it("reports a failed write with the target and the reason", async () => {
    const { sandbox } = await newSandbox((_call, child) => child.finish(1, "", "disk full"));
    await expect(sandbox.writeFile("patch", "changes")).rejects.toThrow(
      /Cannot write \/workspace\/patch.*disk full/,
    );
  });
});

describe("destroy", () => {
  it("is idempotent, forgets the record and tolerates a sandbox that is already gone", async () => {
    const { sandbox, calls } = await newSandbox((_call, child) => child.finish(1, "", "not found"));
    expect(records()).toHaveLength(1);
    await sandbox.destroy();
    await sandbox.destroy();
    expect(calls.filter((call) => call.args[0] === "delete")).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["delete", "--force", sandbox.id]);
    expect(records()).toEqual([]);
  });

  it("fails and keeps the record when the sandbox still answers after a failed delete", async () => {
    const { sandbox } = await newSandbox((call, child) =>
      call.args[0] === "delete" ? child.finish(1, "", "busy") : child.finish(0),
    );
    await expect(sandbox.destroy()).rejects.toThrow(/sandbox delete failed.*busy/);
    expect(records()).toHaveLength(1);
  });
});

describe("cleanup", () => {
  const provider = (h: ReturnType<typeof harness>) =>
    createCloudRunSandboxProvider({ template: "t", root, spawn: h.spawn });

  it("removes old and abandoned sandboxes and leaves young ones in use", async () => {
    const h = harness();
    const p = provider(h);
    const young = await p.create({ labels: { owner: "alive" } });
    const abandoned = await p.create({ labels: { owner: "gone" } });
    writeFileSync(
      join(root, "af-sbx-old.json"),
      JSON.stringify({ createdAt: Date.now() - 3_600_000, labels: { owner: 7, kept: "yes" } }),
    );
    writeFileSync(join(root, "af-sbx-broken.json"), "not json");
    writeFileSync(join(root, "af-sbx-empty.json"), "null");
    writeFileSync(join(root, "unrelated.txt"), "");
    h.calls.length = 0;

    const seen: Record<string, string>[] = [];
    const removed = await p.cleanup(60_000, (labels) => {
      seen.push({ ...labels });
      return labels.owner === "gone" ? true : undefined;
    });
    expect(removed).toBe(4);
    expect(seen).toContainEqual({ kept: "yes" });
    const deleted = h.calls.filter((call) => call.args[0] === "delete").map((c) => c.args[2]);
    expect(deleted.sort()).toEqual(
      [abandoned.id, "af-sbx-broken", "af-sbx-empty", "af-sbx-old"].sort(),
    );
    expect(records().sort()).toEqual([`${young.id}.json`, "unrelated.txt"].sort());
  });

  it("keeps an old sandbox that is still in use, and retries one it could not remove", async () => {
    const h = harness();
    const p = provider(h);
    const sandbox = await p.create({});
    expect(await p.cleanup(0, () => false)).toBe(0);
    h.setScript((call, child) =>
      call.args[0] === "delete" ? child.finish(1, "", "busy") : child.finish(0),
    );
    expect(await p.cleanup(0)).toBe(0);
    expect(records()).toEqual([`${sandbox.id}.json`]);
    h.setScript((_call, child) => child.finish(0));
    expect(await p.cleanup(0)).toBe(1);
    expect(records()).toEqual([]);
  });

  it("finds nothing on an instance that never made a sandbox", async () => {
    rmSync(root, { recursive: true, force: true });
    expect(await provider(harness()).cleanup(0)).toBe(0);
  });
});

/**
 * The CLI as Google documents it, with this machine standing in for the sandbox:
 * `exec` runs the command with only the named environment and reports any
 * failure as exit status 1. It checks the scripts the provider sends, not Cloud Run.
 */
function emulatedCli() {
  const sandboxes = new Set<string>();
  const done = (code: number, err = ""): ChildLike => {
    const child = new FakeChild();
    setImmediate(() => child.finish(code, "", err));
    return child;
  };
  const spawn: SpawnFn = (_command, args, env) => {
    const [verb, ...rest] = args;
    const split = rest.indexOf("--");
    const flags = rest.slice(0, split === -1 ? rest.length : split);
    const id = flags.filter((flag, i) => !flag.startsWith("--") && flags[i - 1] !== "--env").at(-1);
    if (verb === "run") {
      sandboxes.add(id ?? "");
      return done(0);
    }
    if (verb === "delete") return sandboxes.delete(id ?? "") ? done(0) : done(1, "not found");
    if (!sandboxes.has(id ?? "")) return done(1, "no such sandbox");
    const named = flags.filter((_flag, i) => flags[i - 1] === "--env");
    const [file = "", ...argv] = rest.slice(split + 1);
    return nodeSpawn("/bin/sh", ["-c", '"$@" || exit 1', "fake-sandbox", file, ...argv], {
      cwd: "/",
      env: Object.fromEntries(named.map((name) => [name, env[name]])),
      stdio: ["pipe", "pipe", "pipe"],
    });
  };
  return { spawn, sandboxes };
}

describe.skipIf(process.platform === "win32")("the scripts, run by a stand-in CLI", () => {
  async function real() {
    const cli = emulatedCli();
    const provider = createCloudRunSandboxProvider({
      template: "workspace",
      root: join(root, "records"),
      workdir: join(root, "work"),
      spawn: cli.spawn,
      env: { AF_EVERYWHERE: "yes" },
    });
    return { ...cli, provider, sandbox: await provider.create({}) };
  }

  it("returns the command's own status, output and directory", async () => {
    const { sandbox } = await real();
    expect(await sandbox.exec("echo out; echo err >&2; exit 7")).toEqual({
      exitCode: 7,
      stdout: "out\n",
      stderr: "err\n",
      timedOut: false,
    });
    expect((await sandbox.exec("pwd -P && ls -A")).stdout.trim()).toMatch(/\/work$/);
    await sandbox.exec("mkdir -p sub");
    expect((await sandbox.exec("pwd", { cwd: "sub" })).stdout.trim()).toMatch(/\/work\/sub$/);
    expect(await sandbox.exec("true", { cwd: "missing" })).toMatchObject({ exitCode: 126 });
    expect((await sandbox.exec("no-such-program-af")).exitCode).toBe(127);
    // Nothing is left behind by commands that succeeded or whose status was fetched.
    expect(
      (await sandbox.exec("ls /tmp | grep -c '^af-exec-.*status$' || true")).stdout.trim(),
    ).toBe("0");
  });

  it("gives a command the named environment only, with a PATH and a home", async () => {
    vi.stubEnv("AF_HOST_ONLY", "leak");
    const { sandbox } = await real();
    const result = await sandbox.exec(
      'echo "[$AF_HOST_ONLY][$AF_EVERYWHERE][$ONCE]"; test -n "$HOME" && test -n "$PATH" && cat',
      { env: { ONCE: "1" }, stdin: "hello stdin" },
    );
    expect(result).toMatchObject({ exitCode: 0, stdout: "[][yes][1]\nhello stdin" });
    expect((await sandbox.exec('echo "[$ONCE]"')).stdout).toBe("[]\n");
  });

  it("limits packet size in a sandbox with network, and says when it could not", async () => {
    const packetLibrary = join(root, "small.so");
    const start = async (options: { egress?: boolean; packetLibrary: string }) => {
      const steps: Record<string, unknown>[] = [];
      const provider = createCloudRunSandboxProvider({
        template: "workspace",
        root: join(root, "records"),
        workdir: join(root, "work"),
        spawn: emulatedCli().spawn,
        ...options,
      });
      const sandbox = await provider.create({ onStep: (step) => steps.push(step) });
      const { stdout } = await sandbox.exec('printf "[%s]" "$LD_PRELOAD"', {
        env: { LD_PRELOAD: "" },
      });
      rmSync(`/tmp/${sandbox.id}.so`, { force: true });
      return { stdout, packets: steps.find((step) => step.step === "packets"), id: sandbox.id };
    };

    expect(await start({ egress: true, packetLibrary })).toMatchObject({
      stdout: "[]",
      packets: { limited: false, output: expect.stringContaining("lacks the library") as unknown },
    });
    // macOS ignores the variable. Linux refuses this file, and says so.
    writeFileSync(packetLibrary, "not a library");
    const refused = await start({ egress: true, packetLibrary });
    if (process.platform === "linux") {
      expect(refused).toMatchObject({ stdout: "[]", packets: { limited: false } });
    } else {
      expect(refused).toMatchObject({
        stdout: `[/tmp/${refused.id}.so]`,
        packets: { limited: true },
      });
    }
    // Nothing leaves a sandbox without network, so there is nothing to limit.
    const offline = await start({ packetLibrary });
    expect(offline).toMatchObject({ stdout: "[]", packets: undefined });
  });

  it("does not wait for a started sandbox to let go of the CLI's output", async () => {
    const cli = emulatedCli();
    let left: number | undefined;
    const spawn: SpawnFn = (command, args, env) => {
      if (args[0] !== "run") return cli.spawn(command, args, env);
      cli.spawn(command, args, env);
      // The CLI exits at once. What it started keeps its output open.
      const child = nodeSpawn("/bin/sh", ["-c", "sleep 20 & echo $!"], { stdio: "pipe" });
      child.stdout.on("data", (chunk: Buffer) => (left = Number(chunk.toString())));
      return child;
    };
    const provider = createCloudRunSandboxProvider({
      template: "workspace",
      root: join(root, "records"),
      workdir: join(root, "work"),
      spawn,
    });
    try {
      const started = Date.now();
      await provider.create({});
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      if (left) process.kill(left);
    }
  });

  it.skipIf(process.getuid?.() === 0)("gives a command a home it can write to", async () => {
    const { sandbox } = await real();
    const locked = join(root, "home");
    mkdirSync(locked, { mode: 0o555 });
    const result = await sandbox.exec('touch "$HOME/.probe" && rm "$HOME/.probe" && echo "$HOME"', {
      env: { HOME: locked },
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "/tmp/af-home\n" });
  });

  it.skipIf(process.getuid?.() === 0)(
    "works in a directory of its own when the usual one is not writable",
    async () => {
      const workdir = join(root, "locked");
      mkdirSync(workdir, { mode: 0o555 });
      const provider = createCloudRunSandboxProvider({
        template: "workspace",
        root: join(root, "records"),
        workdir,
        fallbackWorkdir: join(root, "own"),
        spawn: emulatedCli().spawn,
      });
      const onStep = vi.fn();
      const sandbox = await provider.create({ onStep });
      expect(sandbox.workdir).toBe(join(root, "own"));
      expect(onStep).toHaveBeenLastCalledWith(
        expect.objectContaining({
          step: "prepare",
          workdir: join(root, "own"),
          about: expect.stringMatching(/^user \d+:\d+, home /) as unknown,
          output: expect.stringContaining("Permission denied") as unknown,
        }),
      );
      await sandbox.writeFile("a.txt", "saved");
      expect(await sandbox.exec("cat a.txt")).toMatchObject({ exitCode: 0, stdout: "saved" });
    },
  );

  it("round-trips bytes through nested paths and names a missing file", async () => {
    const { sandbox } = await real();
    const bytes = new Uint8Array([0, 1, 2, 255, 10, 13]);
    await sandbox.writeFile("deep/er/blob.bin", bytes);
    expect(Buffer.from(await sandbox.readFile("deep/er/blob.bin"))).toEqual(Buffer.from(bytes));
    await expect(sandbox.readFile("nope.txt")).rejects.toThrow(/Cannot read .*\/work\/nope\.txt/);
  });

  it("times out and kills what the command started", async () => {
    const { sandbox } = await real();
    const started = Date.now();
    const result = await sandbox.exec("(sleep 30 & echo $! > child.pid); echo started; sleep 30", {
      timeoutMs: 500,
    });
    expect(result).toMatchObject({ timedOut: true, exitCode: 124 });
    expect(result.stdout).toContain("started");
    expect(Date.now() - started).toBeLessThan(15_000);
    // Without setsid (macOS) a background job leaves the tree and outlives the kill.
    if ((await sandbox.exec("command -v setsid")).exitCode !== 0) return;
    const left = await sandbox.exec('ps -p "$(cat child.pid)" -o stat=');
    expect(left.stdout.trim()).toMatch(/^$|^Z/);
    expect(
      (await sandbox.exec("ls /tmp | grep -c '^af-exec-.*status$' || true")).stdout.trim(),
    ).toBe("0");
  }, 30_000);

  it("destroys once and sweeps what is left", async () => {
    const { sandbox, provider, sandboxes } = await real();
    const other = await provider.create({});
    await sandbox.destroy();
    await expect(sandbox.destroy()).resolves.toBeUndefined();
    expect([...sandboxes]).toEqual([other.id]);
    expect(await provider.cleanup(60 * 60_000)).toBe(0);
    expect(await provider.cleanup(0)).toBe(1);
    expect(sandboxes.size).toBe(0);
    expect(await sandbox.exec("echo gone")).toMatchObject({ exitCode: 125 });
  });
});
