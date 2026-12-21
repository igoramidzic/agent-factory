import { EventEmitter } from "node:events";
import { PassThrough, type Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { cleanupOrphans, createDockerSandboxProvider, listSandboxes, parseSizeMb } from "../src";
import type { ChildLike, SpawnFn } from "../src";
import { defaultSpawn, run, TailBuffer } from "../src/process";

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

/** `script` decides how each spawned process behaves; default is a clean empty exit. */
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
    // Let the caller attach listeners and write stdin before the script responds.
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

const baseOptions = { image: "img:1", runtime: "podman" };

describe("create", () => {
  it("builds a hardened run command with no mounts or env", async () => {
    const { spawn, calls } = harness();
    const provider = createDockerSandboxProvider({
      ...baseOptions,
      network: "none",
      memory: "3g",
      cpus: "2",
      pidsLimit: 200,
      spawn,
    });
    const sandbox = await provider.create({ labels: { task: "t1", "agent-factory": "0" } });

    const run = calls[0];
    expect(run?.command).toBe("podman");
    const args = run?.args ?? [];
    expect(args.slice(0, 3)).toEqual(["run", "-d", "--rm"]);
    expect(args.slice(-3)).toEqual(["img:1", "sleep", "infinity"]);
    const pair = (flag: string, value: string) => {
      const i = args.indexOf(flag);
      expect(args.slice(i, i + 2)).toEqual([flag, value]);
    };
    pair("--network", "none");
    pair("--memory", "3g");
    pair("--cpus", "2");
    pair("--pids-limit", "200");
    pair("--cap-drop", "ALL");
    pair("--security-opt", "no-new-privileges");
    expect(args).not.toContain("--workdir");
    expect(args).toContain("--init");
    expect(args).toContain("agent-factory=1");
    expect(args).not.toContain("agent-factory=0");
    expect(args).toContain("task=t1");
    // The one volume is the workdir, made by the runtime: nothing of the host's.
    pair("--volume", "/workspace");
    expect(args.filter((arg) => arg === "--volume")).toHaveLength(1);
    expect(args.join(" ")).not.toMatch(/(^| )(-v|--mount|-e|--env|--privileged)( |$)/);
    expect(args[args.indexOf("--name") + 1]).toMatch(/^af-sbx-[0-9a-f]{16}$/);
    expect(sandbox.id).toBe(args[args.indexOf("--name") + 1]);
    expect(sandbox.workdir).toBe("/workspace");
    // Second call prepares an empty workdir.
    expect(calls[1]?.args.join(" ")).toContain("find");
  });

  it("opens the workdir up as root when the image's user cannot write there", async () => {
    let attempts = 0;
    const { spawn, calls } = harness((call, child) =>
      call.args.includes("af-prepare") && attempts++ === 0
        ? child.finish(1, "", "mkdir: cannot create directory '/workspace': Permission denied")
        : child.finish(0),
    );
    await createDockerSandboxProvider({ ...baseOptions, spawn }).create({});
    const asRoot = calls.find((call) => call.args.includes("af-prepare-root"));
    expect(asRoot?.args.slice(0, 3)).toEqual(["exec", "--user", "0"]);
    expect(asRoot?.args.join(" ")).toContain("chmod 1777");
    expect(calls.filter((call) => call.args.includes("af-prepare"))).toHaveLength(2);
    expect(calls.some((call) => call.args[0] === "rm")).toBe(false);
  });

  it("adds no volume of its own where the operator mounts one at the workdir", async () => {
    const { spawn, calls } = harness();
    await createDockerSandboxProvider({
      ...baseOptions,
      volumes: ["work:/workspace/", "home:/root/.gemini"],
      spawn,
    }).create({});
    const args = calls[0]?.args ?? [];
    expect(args.filter((arg) => arg === "--volume")).toHaveLength(2);
    expect(args).not.toContain("/workspace");
  });

  it("uses spec.image over the default and applies defaults", async () => {
    const { spawn, calls } = harness();
    await createDockerSandboxProvider({ image: "default:1", spawn }).create({ image: "custom:2" });
    const args = calls[0]?.args ?? [];
    expect(calls[0]?.command).toBe("docker");
    expect(args).toContain("custom:2");
    expect(args[args.indexOf("--network") + 1]).toBe("bridge");
    expect(args[args.indexOf("--pids-limit") + 1]).toBe("1024");
    expect(args).not.toContain("--memory");
  });

  it("removes the container and throws when workdir preparation fails", async () => {
    const { spawn, calls } = harness((call, child) =>
      call.args.includes("af-prepare") ? child.finish(1, "", "boom") : child.finish(0),
    );
    await expect(createDockerSandboxProvider({ ...baseOptions, spawn }).create({})).rejects.toThrow(
      /boom/,
    );
    expect(calls.at(-1)?.args.slice(0, 2)).toEqual(["rm", "-f"]);
  });

  it("throws when the runtime cannot be started", async () => {
    const spawn: SpawnFn = () => {
      const child = new FakeChild();
      setImmediate(() => child.emit("error", new Error("spawn podman ENOENT")));
      return child;
    };
    await expect(createDockerSandboxProvider({ ...baseOptions, spawn }).create({})).rejects.toThrow(
      /ENOENT/,
    );
  });

  it("surfaces the runtime's startup error without trying to prepare a container", async () => {
    const { spawn, calls } = harness((_call, child) => child.finish(125, "", "image not found"));
    await expect(createDockerSandboxProvider({ ...baseOptions, spawn }).create({})).rejects.toThrow(
      /podman run failed: image not found/,
    );
    expect(calls).toHaveLength(1);
  });
});

async function newSandbox(
  script?: Parameters<typeof harness>[0],
  extra: { maxOutputBytes?: number } = {},
) {
  const h = harness();
  const sandbox = await createDockerSandboxProvider({
    ...baseOptions,
    ...extra,
    spawn: h.spawn,
  }).create({});
  h.calls.length = 0;
  h.children.length = 0;
  if (script) h.setScript(script);
  return { ...h, sandbox };
}

describe("setup exchange", () => {
  it("answers a real child in both directions, keeping only the requested output tail", async () => {
    let input: Writable;
    let output = "";
    const script = 'process.stdout.write("ready"); process.stdin.pipe(process.stdout)';
    const result = await run(defaultSpawn, process.execPath, ["-e", script], {
      maxOutputBytes: 4,
      timeoutMs: 3000,
      exchange(stdin) {
        input = stdin;
      },
      onOutput(stream, chunk) {
        if (stream !== "stdout") return;
        output += Buffer.from(chunk).toString();
        if (output === "ready") input.write("hello");
        if (output === "readyhello") input.end("done");
      },
    });
    expect(result.exitCode).toBe(0);
    expect(output).toBe("readyhellodone");
    expect(result.stdout.toString()).toBe("done");
  });

  it("tolerates a child exiting without consuming a pending exchange write", async () => {
    const result = await run(defaultSpawn, process.execPath, ["-e", "process.exit(7)"], {
      exchange: (stdin) => stdin.end(Buffer.alloc(1024 * 1024)),
      timeoutMs: 3000,
    });
    expect(result.exitCode).toBe(7);
  });

  it("rejects mixed input and non-preparation boxes before any exchange", async () => {
    const { spawn, calls } = harness();
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    const box = await provider.create({});
    const seed = await provider.create({ privateWorkspace: "prepare" });
    const exchange = vi.fn();
    await expect(box.exec("hello", { exchange })).rejects.toThrow(/preparation/);
    await expect(seed.exec("hello", { exchange, stdin: "" })).rejects.toThrow(/stdin/);
    await seed.freeze!();
    await expect(seed.exec("hello", { exchange })).rejects.toThrow(/preparation/);
    expect(exchange).not.toHaveBeenCalled();
    expect(calls.some((c) => c.args.includes("af-exec"))).toBe(false);
  });

  it.each(["timeout", "abort", "open", "output"])(
    "closes exchange input and stops the container on %s",
    async (failure) => {
      const h = harness();
      const seed = await createDockerSandboxProvider({ ...baseOptions, spawn: h.spawn }).create({
        privateWorkspace: "prepare",
      });
      const cancel = new AbortController();
      let process: FakeChild;
      h.setScript((call, child) => {
        if (call.args[0] === "kill") {
          child.finish(0);
          process.finish(137);
        } else {
          process = child;
          child.stdout.write("ready");
        }
      });
      const request = seed.exec("hello", {
        signal: cancel.signal,
        timeoutMs: failure === "timeout" ? 20 : 1000,
        exchange() {
          if (failure === "open") throw Error("bad setup");
        },
        onOutput() {
          if (failure === "abort") cancel.abort();
          if (failure === "output") throw Error("bad frame");
        },
      });
      if (failure === "timeout")
        await expect(request).resolves.toMatchObject({ exitCode: 124, timedOut: true });
      else if (failure === "abort")
        await expect(request).resolves.toMatchObject({ exitCode: 130, timedOut: false });
      else await expect(request).rejects.toThrow(/exchange/);
      expect(process!.stdin.destroyed).toBe(true);
      expect(h.calls.filter((c) => c.args[0] === "kill")).toHaveLength(1);
    },
  );
});

describe("exec", () => {
  it("passes env by name only and the values through the process environment", async () => {
    const { sandbox, calls } = await newSandbox((call, child) => {
      if (call.args.includes("af-exec")) child.finish(0, "ok");
      else child.finish(0);
    });
    const result = await sandbox.exec("echo hi", {
      cwd: "sub/dir",
      env: { TOKEN: "s3cr3t-value", B: "2" },
      stdin: "input",
    });
    expect(result).toEqual({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false });
    const call = calls[0];
    const args = call?.args ?? [];
    expect(args.slice(0, 4)).toEqual(["exec", "-i", "--workdir", "/workspace/sub/dir"]);
    expect(args.filter((a) => a === "--env")).toHaveLength(2);
    expect(args).toContain("TOKEN");
    expect(args.join("\0")).not.toContain("s3cr3t-value");
    expect(call?.env.TOKEN).toBe("s3cr3t-value");
    expect(args.at(-1)).toBe("echo hi");
    expect(args).toContain("bash");
    expect(Buffer.concat(call?.stdin ?? []).toString()).toBe("input");
  });

  it("rejects invalid env names rather than building a bad argv", async () => {
    const { sandbox } = await newSandbox();
    await expect(sandbox.exec("true", { env: { "A=B": "x" } })).rejects.toThrow(
      /Invalid environment/,
    );
  });

  it("does not throw on a non-zero exit", async () => {
    const { sandbox } = await newSandbox((_c, child) => child.finish(3, "", "bad"));
    expect(await sandbox.exec("false")).toMatchObject({
      exitCode: 3,
      stderr: "bad",
      timedOut: false,
    });
  });

  it("caps output at maxOutputBytes, keeping the tail", async () => {
    const { sandbox } = await newSandbox(
      (call, child) => {
        if (call.args.includes("af-exec")) {
          child.stdout.write("0123456789");
          child.stdout.write("abcdefghij");
          child.finish(0, "", "xxxxxEND");
        } else child.finish(0);
      },
      { maxOutputBytes: 8 },
    );
    const result = await sandbox.exec("noisy");
    expect(result.stdout).toBe("cdefghij");
    expect(result.stderr).toBe("xxxxxEND");
  });

  it("on timeout kills the in-container tree, reports timedOut and exit 124", async () => {
    const { sandbox, calls, children } = await newSandbox((call, child) => {
      // The exec hangs; the kill helper succeeds, and killing it ends the hung exec.
      if (call.args.includes("af-kill")) {
        child.finish(0);
        children[0]?.finish(137);
      } else if (call.args.includes("af-exec")) child.stdout.write("partial");
    });
    const result = await sandbox.exec("sleep 100", { timeoutMs: 20 });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    expect(result.stdout).toBe("partial");
    const exec = calls.find((c) => c.args.includes("af-exec"));
    const kill = calls.find((c) => c.args.includes("af-kill"));
    expect(kill?.args.at(-1)).toBe(exec?.args.at(-2)); // same pid file
    expect(kill?.args.join(" ")).toContain("kill_tree");
  });

  it("returns early without spawning when the signal is already aborted", async () => {
    const { sandbox, calls } = await newSandbox();
    const result = await sandbox.exec("x", { signal: AbortSignal.abort() });
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(130);
    expect(calls).toHaveLength(0);
  });

  it("ends the client after cancellation even when the in-container kill fails", async () => {
    const controller = new AbortController();
    const { sandbox, children, calls } = await newSandbox((call, child) => {
      if (call.args.includes("af-exec")) {
        child.stdout.write("working");
        controller.abort();
      } else child.emit("error", new Error("runtime unavailable"));
    });
    vi.useFakeTimers();
    try {
      const result = sandbox.exec("work", { signal: controller.signal, timeoutMs: 100 });
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({ stdout: "working", exitCode: 130, timedOut: false });
      expect(calls.filter((call) => call.args.includes("af-kill"))).toHaveLength(1);
      expect(children[0]?.killed).toEqual(["SIGKILL"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("files", () => {
  it("readFile resolves relative paths and throws when missing", async () => {
    const { sandbox, calls } = await newSandbox((call, child) => {
      if (call.args.includes("/workspace/gone")) child.finish(1, "", "cat: No such file");
      else child.finish(0, "data");
    });
    expect(Buffer.from(await sandbox.readFile("a/b.txt")).toString()).toBe("data");
    expect(calls[0]?.args.slice(-3)).toEqual(["cat", "--", "/workspace/a/b.txt"]);
    await expect(sandbox.readFile("gone")).rejects.toThrow(
      /Cannot read \/workspace\/gone.*No such file/,
    );
  });

  it("writeFile streams bytes through stdin", async () => {
    const { sandbox, calls } = await newSandbox();
    await sandbox.writeFile("/tmp/x/y.bin", new Uint8Array([0, 255, 10]));
    expect(Buffer.concat(calls[0]?.stdin ?? [])).toEqual(Buffer.from([0, 255, 10]));
    expect(calls[0]?.args).toContain("/tmp/x/y.bin");
    expect(calls[0]?.args).not.toContain("--env");
  });

  it("reports a failed write with the target and the runtime's reason", async () => {
    const { sandbox } = await newSandbox((_call, child) => child.finish(1, "", "disk full"));
    await expect(sandbox.writeFile("patch", "changes")).rejects.toThrow(
      /Cannot write \/workspace\/patch.*disk full/,
    );
  });
});

describe("destroy", () => {
  it("is idempotent and tolerates a container that is already gone", async () => {
    const { sandbox, calls } = await newSandbox((_c, child) =>
      child.finish(1, "", "Error: no such container"),
    );
    await sandbox.destroy();
    await sandbox.destroy();
    expect(calls.filter((c) => c.args[0] === "rm")).toHaveLength(1);
    expect(calls[0]?.args.slice(0, 2)).toEqual(["rm", "-f"]);
  });

  it("surfaces unexpected removal failures", async () => {
    const { sandbox } = await newSandbox((_c, child) => child.finish(125, "", "daemon exploded"));
    await expect(sandbox.destroy()).rejects.toThrow(/daemon exploded/);
  });
});

describe("cleanupOrphans", () => {
  it("scopes creation, listing, removal and sweeps to the same factory", async () => {
    const { spawn, calls } = harness();
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn, factoryId: "run-a" });
    await provider.create({ labels: { "agent-factory": "1" } });
    expect(calls[0]?.args).toContain("agent-factory=run-a");
    expect(calls[0]?.args).not.toContain("agent-factory=1");
    await provider.list?.();
    expect(await provider.remove?.("outside")).toBe(false);
    expect(await provider.cleanup(0)).toBe(0);
    const listings = calls.filter((call) => call.args[0] === "ps");
    expect(listings).toHaveLength(3);
    for (const call of listings) expect(call.args).toContain("label=agent-factory=run-a");
  });

  it("continues sweeping across races and only counts successful removals", async () => {
    const { spawn, calls } = harness(({ args }, child) => {
      if (args[0] === "ps") return child.finish(0, "gone\nbusy\nold\n");
      if (args[0] === "inspect") return child.finish(args.at(-1) === "gone" ? 1 : 0, "{}");
      child.finish(args.at(-1) === "busy" ? 1 : 0);
    });
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    expect(await provider.cleanup(0)).toBe(1);
    expect(calls.filter(({ args }) => args[0] === "rm").map(({ args }) => args.at(-1))).toEqual([
      "busy",
      "old",
    ]);
  });

  it("removes only old factory containers", async () => {
    const created: Record<string, string> = {
      old: String(1_000),
      young: String(99_000),
      unlabeled: "",
    };
    const { spawn, calls } = harness((call, child) => {
      if (call.args[0] === "ps") child.finish(0, "old\nyoung\nunlabeled\n");
      else if (call.args[0] === "inspect")
        child.finish(
          0,
          `${JSON.stringify({ "agent-factory": "1", "agent-factory.created-at": created[call.args.at(-1) ?? ""] ?? "" })}\n`,
        );
      else child.finish(0);
    });
    const removed = await cleanupOrphans({
      runtime: "podman",
      olderThanMs: 60_000,
      now: () => 100_000,
      spawn,
    });
    expect(removed).toBe(2);
    expect(calls[0]?.args).toContain("label=agent-factory=1");
    const rms = calls.filter((c) => c.args[0] === "rm").map((c) => c.args.at(-1));
    expect(rms).toEqual(["old", "unlabeled"]);
  });
});

describe("cleanupOrphans with an owner check", () => {
  it("goes by the owner, and by age only when the owner is unknown", async () => {
    const labels: Record<string, Record<string, string>> = {
      old: { "agent-factory": "1", "agent-factory.created-at": "1000" },
      long: { "agent-factory": "1", "agent-factory.created-at": "1000", owner: "alive" },
      mine: { "agent-factory": "1", "agent-factory.created-at": "99000", owner: "alive" },
      theirs: { "agent-factory": "1", "agent-factory.created-at": "99000", owner: "gone" },
    };
    const { spawn, calls } = harness((call, child) => {
      if (call.args[0] === "ps") child.finish(0, "old\nlong\nmine\ntheirs\n");
      else if (call.args[0] === "inspect")
        child.finish(0, `${JSON.stringify(labels[call.args.at(-1) ?? ""])}\n`);
      else child.finish(0);
    });
    const asked: Array<[Record<string, string>, number]> = [];
    const removed = await cleanupOrphans({
      olderThanMs: 60_000,
      now: () => 100_000,
      spawn,
      abandoned: (seen, age) => {
        asked.push([{ ...seen }, age]);
        return seen.owner === undefined ? undefined : seen.owner === "gone";
      },
    });
    expect(removed).toBe(2);
    const rms = calls.filter((c) => c.args[0] === "rm").map((c) => c.args.at(-1));
    expect(rms).toEqual(["old", "theirs"]);
    // Asked without the factory's own labels.
    expect(asked).toEqual([
      [{}, 99_000],
      [{ owner: "alive" }, 99_000],
      [{ owner: "alive" }, 1000],
      [{ owner: "gone" }, 1000],
    ]);
  });
});

describe("volumes", () => {
  it("mounts the configured named volumes into every sandbox", async () => {
    const { spawn, calls } = harness();
    await createDockerSandboxProvider({
      ...baseOptions,
      volumes: ["agent-home:/root/.gemini", "cache_1:/var/cache"],
      spawn,
    }).create({});
    const args = calls[0]?.args ?? [];
    const mounts = args.flatMap((arg, i) => (arg === "--volume" ? [args[i + 1]] : []));
    // The operator's, then the workdir's own.
    expect(mounts).toEqual(["agent-home:/root/.gemini", "cache_1:/var/cache", "/workspace"]);
  });

  it("refuses a host path, a relative target and mount options", () => {
    for (const volume of ["/Users/me/code:/code", "./here:/code", "home:relative", "home:/x:rw"]) {
      expect(() => createDockerSandboxProvider({ ...baseOptions, volumes: [volume] })).toThrow(
        /Invalid sandbox volume/,
      );
    }
  });
});

describe("TailBuffer", () => {
  it("keeps the last bytes across chunk boundaries", () => {
    const buffer = new TailBuffer(5);
    for (const part of ["ab", "cdef", "g"]) buffer.push(Buffer.from(part));
    expect(buffer.toBuffer().toString()).toBe("cdefg");
  });
});

describe("container environment and files", () => {
  it("sets the container environment by name and copies the configured files in", async () => {
    const { spawn, calls } = harness();
    const provider = createDockerSandboxProvider({
      ...baseOptions,
      spawn,
      env: { HTTPS_PROXY: "http://proxy.internal:3128" },
      files: [{ source: "/host/settings.json", target: "/root/.agent/settings.json" }],
    });
    await provider.create({ labels: {} });

    const run = calls[0];
    const at = run?.args.indexOf("HTTPS_PROXY") ?? -1;
    expect(run?.args[at - 1]).toBe("--env");
    expect(run?.args.join("\0")).not.toContain("proxy.internal");
    expect(run?.env.HTTPS_PROXY).toBe("http://proxy.internal:3128");

    const name = run?.args[(run?.args.indexOf("--name") ?? -1) + 1];
    expect(calls.map((call) => call.args.slice(0, 2).join(" "))).toEqual([
      "run -d",
      `exec ${name}`,
      `exec ${name}`,
      "cp /host/settings.json",
    ]);
    expect(calls[2]?.args).toEqual(["exec", name, "mkdir", "-p", "--", "/root/.agent"]);
    expect(calls[3]?.args).toEqual([
      "cp",
      "/host/settings.json",
      `${name}:/root/.agent/settings.json`,
    ]);
  });

  it("removes the container when a file cannot be copied", async () => {
    const { spawn, calls } = harness((call, child) => {
      if (call.args[0] === "cp") child.finish(1, "", "no such file");
      else child.finish(0);
    });
    const provider = createDockerSandboxProvider({
      ...baseOptions,
      spawn,
      files: [{ source: "/missing", target: "/etc/thing" }],
    });
    await expect(provider.create({ labels: {} })).rejects.toThrow(/Could not copy \/missing/);
    expect(calls.at(-1)?.args.slice(0, 2)).toEqual(["rm", "-f"]);
  });

  it("rejects an invalid environment name", async () => {
    const { spawn, calls } = harness();
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn, env: { "A B": "1" } });
    await expect(provider.create({ labels: {} })).rejects.toThrow(/Invalid environment variable/);
    expect(calls).toHaveLength(0);
  });
});

describe("exec output", () => {
  it("keeps streams separate and decodes characters split between chunks", async () => {
    const { sandbox } = await newSandbox((call, child) => {
      if (!call.args.includes("af-exec")) return child.finish(0);
      child.stdout.write("one\n");
      child.stderr.write("warn\n");
      // A multi-byte character split across two chunks arrives whole.
      const euro = Buffer.from("€\n");
      child.stdout.write(euro.subarray(0, 1));
      child.stdout.write(euro.subarray(1));
      child.finish(0);
    });
    const result = await sandbox.exec("run");
    expect(result.stdout).toBe("one\n€\n");
    expect(result.stderr).toBe("warn\n");
  });
});

function inspectEntry(name: string, labels: Record<string, string>, status: string) {
  return {
    Name: `/${name}`,
    Created: "2026-01-01T00:00:00Z",
    Config: { Image: "img:1", Labels: { "agent-factory": "1", ...labels } },
    State: { Status: status },
  };
}

describe("listSandboxes", () => {
  it("lists factory containers newest first with usage for the running ones", async () => {
    const { spawn, calls } = harness((call, child) => {
      switch (call.args[0]) {
        case "ps":
          return child.finish(0, "aaa\nbbb\n");
        case "inspect":
          return child.finish(
            0,
            JSON.stringify([
              inspectEntry(
                "af-old",
                { "agent-factory.created-at": "1000", "agent-factory.task": "t1" },
                "exited",
              ),
              inspectEntry(
                "af-new",
                { "agent-factory.created-at": "2000", "agent-factory.task": "t2" },
                "running",
              ),
            ]),
          );
        case "stats":
          return child.finish(0, "af-new|12.50%|256MiB / 4GiB\n");
        default:
          return child.finish(0);
      }
    });
    const sandboxes = await listSandboxes({ runtime: "podman", spawn });
    expect(calls[0]?.args).toEqual([
      "ps",
      "-a",
      "-q",
      "--no-trunc",
      "--filter",
      "label=agent-factory=1",
    ]);
    expect(calls[1]?.args).toEqual(["inspect", "aaa", "bbb"]);
    expect(calls[2]?.args.at(-1)).toBe("af-new");
    expect(sandboxes).toEqual([
      {
        id: "af-new",
        image: "img:1",
        labels: { "agent-factory.task": "t2" },
        status: "running",
        createdAt: new Date(2000),
        cpuPercent: 12.5,
        memUsedMb: 256,
        memLimitMb: 4096,
      },
      {
        id: "af-old",
        image: "img:1",
        labels: { "agent-factory.task": "t1" },
        status: "exited",
        createdAt: new Date(1000),
        cpuPercent: null,
        memUsedMb: null,
        memLimitMb: null,
      },
    ]);
  });

  it("is empty without containers, and still lists when usage cannot be read", async () => {
    const none = harness((_call, child) => child.finish(0, ""));
    expect(await listSandboxes({ spawn: none.spawn })).toEqual([]);
    expect(none.calls).toHaveLength(1);

    const noStats = harness((call, child) => {
      if (call.args[0] === "ps") return child.finish(0, "aaa\n");
      if (call.args[0] === "inspect")
        return child.finish(0, JSON.stringify([inspectEntry("af-one", {}, "running")]));
      return child.finish(125, "", "cgroups unavailable");
    });
    const [only] = await listSandboxes({ spawn: noStats.spawn });
    expect(only).toMatchObject({ id: "af-one", status: "running", cpuPercent: null });
    expect(only?.createdAt).toEqual(new Date("2026-01-01T00:00:00Z"));
  });

  it("throws when the runtime cannot list", async () => {
    const { spawn } = harness((_call, child) => child.finish(125, "", "cannot connect"));
    await expect(listSandboxes({ runtime: "podman", spawn })).rejects.toThrow(/podman ps failed/);
  });
});

describe("remove", () => {
  const script = (call: Call, child: FakeChild) => {
    if (call.args[0] === "ps") return child.finish(0, "aaa\n");
    if (call.args[0] === "inspect")
      return child.finish(0, JSON.stringify([inspectEntry("af-one", {}, "running")]));
    return child.finish(0);
  };

  it("removes a container the factory made", async () => {
    const { spawn, calls } = harness(script);
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    expect(await provider.remove?.("af-one")).toBe(true);
    expect(calls.at(-1)?.args).toEqual(["rm", "-f", "--volumes", "af-one"]);
    expect(calls.some((call) => call.args[0] === "stats")).toBe(false);
  });

  it("never removes a container that is not the factory's", async () => {
    const { spawn, calls } = harness(script);
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    expect(await provider.remove?.("someone-elses-database")).toBe(false);
    expect(calls.some((call) => call.args[0] === "rm")).toBe(false);
  });
});

describe("parseSizeMb", () => {
  it("reads the sizes container runtimes print", () => {
    expect(parseSizeMb("256MiB")).toBe(256);
    expect(parseSizeMb("1.5GiB")).toBe(1536);
    expect(parseSizeMb(" 512kB ")).toBe(0.5);
    expect(parseSizeMb("2GB")).toBe(2000);
    expect(parseSizeMb("--")).toBeNull();
    expect(parseSizeMb("")).toBeNull();
  });
});

it("isolates package managers in both private volumes without host settings", async () => {
  const name = "a".repeat(64);
  const mounts = JSON.stringify([{ Type: "volume", Destination: "/workspace", Name: name }]);
  const { spawn, calls } = harness(({ args }, child) =>
    child.finish(0, args[0] === "inspect" ? 'false\n{"agent-factory.seed-v1":"1"}\n' + mounts : ""),
  );
  const provider = createDockerSandboxProvider({
    ...baseOptions,
    spawn,
    env: { INJECTED: "never" },
    volumes: ["shared:/cache"],
  });
  const seed = await provider.create({ privateWorkspace: "prepare" });
  await seed.freeze!();
  await provider.create({ privateWorkspace: { seed: seed.id } });
  const runs = calls.filter((call) => call.args[0] === "run");
  expect(runs).toHaveLength(2);
  for (const { args } of runs) {
    expect(args).toEqual(
      expect.arrayContaining([
        "none",
        "--http-proxy=false",
        "COREPACK_ENABLE_NETWORK=0",
        "PNPM_CONFIG_PM_ON_FAIL=error",
        "PNPM_CONFIG_OFFLINE=true",
        "PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false",
      ]),
    );
    expect(args.join(" ")).not.toMatch(/INJECTED|shared:/);
  }
  expect(runs[1]?.args).toContain(name + ":/af-seed:ro,nocopy");
  expect(runs[0]?.args).toContain("/workspace");
  expect(runs[1]?.args).toContain("/workspace");
});

it.each([
  [9, "0::/\noom_kill 1\n", 0, true],
  [9, "0::/\noom_kill 0\n", 0, undefined],
  [137, "0::/\noom 0\noom_kill 1\noom_group_kill 0\n", 0, true],
  [137, "0::/\noom 1\noom_kill 0\n", 0, undefined],
  [137, "0::/other\noom_kill 2\n", 0, undefined],
  [137, "0::/\noom_kill 1\n", 1, undefined],
] as const)(
  "checks private memory evidence for exit %i (%s, status %i)",
  async (exitCode, events, status, expected) => {
    const mount = { Type: "volume", Destination: "/workspace", Name: "a".repeat(64) };
    const h = harness(({ args }, child) => {
      if (args[0] === "inspect")
        return child.finish(0, 'false\n{"agent-factory.seed-v1":"1"}\n' + JSON.stringify([mount]));
      if (args.at(-1) === "pnpm test") return child.finish(exitCode, "", "oom_kill 99");
      if (args.includes("/sys/fs/cgroup/memory.events")) return child.finish(status, events);
      child.finish(0);
    });
    const box = await createDockerSandboxProvider({ ...baseOptions, spawn: h.spawn }).create({
      privateWorkspace: { seed: "af-sbx-" + "a".repeat(16) },
    });
    const result = await box.exec("pnpm test");
    expect(result).toMatchObject({ exitCode, stdout: "", stderr: "oom_kill 99" });
    expect(result.oomKilled).toBe(expected);
    expect(h.calls.filter(({ args }) => args.at(-1) === "pnpm test")).toHaveLength(1);
  },
);

it("rejects a live, foreign or non-volume preparation before mounting any path", async () => {
  const seed = "af-sbx-" + "a".repeat(16);
  const mount = { Type: "volume", Destination: "/workspace", Name: "c".repeat(64) };
  for (const [running, factory, overrides] of [
    [true, "1", {}],
    [false, "other", {}],
    [false, "1", { Type: "bind" }],
    [false, "1", { Destination: "/cache" }],
    [false, "1", { Name: "/host/secrets" }],
  ] as const) {
    const labels = { "agent-factory.seed-v1": factory };
    const output = [
      String(running),
      JSON.stringify(labels),
      JSON.stringify([{ ...mount, ...overrides }]),
    ];
    const { spawn, calls } = harness((_call, child) => child.finish(0, output.join("\n")));
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    await expect(provider.create({ privateWorkspace: { seed } })).rejects.toThrow(
      "Invalid workspace",
    );
    expect(calls.map((call) => call.args[0])).toEqual(["inspect"]);
  }
});

describe("persistent offline preparations", () => {
  const installed = "sha256:" + "d".repeat(64);
  const fullId = "b".repeat(64);
  const policy = { ttlMs: 48 * 60 * 60_000, maxEntries: 2 };
  const key = "private repo id / revision / requester / environment version / image";
  function runtime() {
    let actual = installed;
    let mounts = "/workspace:volume;";
    let broken = false;
    let record = "";
    let extras = "";
    const test = harness(({ args }, child) => {
      if (args[0] === "create") {
        const labels: Record<string, string> = {};
        for (const [i, flag] of args.entries()) {
          if (flag !== "--label") continue;
          const [name, value] = args[i + 1]!.split("=");
          labels[name!] = value!;
        }
        const owner = args[args.indexOf("--name") + 1];
        record = "/" + owner + "|" + installed + "|created|" + JSON.stringify(labels);
      }
      if (args[0] === "ps" && args.includes("label=agent-factory.prepared-v1=one"))
        return child.finish(broken ? 125 : 0, record ? fullId : "");
      if (args[0] === "inspect")
        return child.finish(0, args.includes(fullId) ? record + extras : installed + "|" + mounts);
      if (args[0] === "image") return child.finish(0, actual);
      child.finish(0);
    });
    const provider = () =>
      createDockerSandboxProvider({
        ...baseOptions,
        factoryId: "one",
        spawn: test.spawn,
        preparedCache: policy,
      });
    return {
      provider,
      calls: test.calls,
      otherMount: () => {
        mounts += "/cache:volume;";
      },
      retag: () => {
        actual = "sha256:" + "f".repeat(64);
      },
      fail: () => {
        broken = true;
      },
      extend: (lines: string[]) => {
        extras = "\n" + lines.join("\n");
      },
    };
  }

  it("never serializes credentials and refuses mismatched identities, tags and cancelled lookups", async () => {
    const { provider, calls, retag, fail } = runtime();
    const seed = await provider().create({ privateWorkspace: "prepare" });
    expect(await seed.retainPrepared!(key)).toBe(false);
    await seed.freeze!();
    expect(await seed.retainPrepared!(key)).toBe(true);
    expect(await seed.retainPrepared!(key)).toBe(false);
    const owner = calls.find(({ args }) => args[0] === "create")!;
    expect(owner.args).toEqual(
      expect.arrayContaining([
        "--network",
        "none",
        "--volumes-from",
        seed.id + ":ro",
        "--http-proxy=false",
        "--pull=never",
        installed,
      ]),
    );
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain(key);
    const next = provider();
    const ready = await next.restorePrepared!(key, baseOptions.image);
    expect(ready?.id).toBe(owner.args[owner.args.indexOf("--name") + 1]);
    expect(await ready!.retainPrepared!(key)).toBe(true);
    expect(await ready!.retainPrepared!(key + "other")).toBe(false);
    expect(await next.restorePrepared!(key + "changed", baseOptions.image)).toBeUndefined();
    expect(
      await next.restorePrepared!(key, baseOptions.image, AbortSignal.abort()),
    ).toBeUndefined();
    retag();
    expect(await next.restorePrepared!(key, baseOptions.image)).toBeUndefined();
    fail();
    expect(await next.restorePrepared!(key, baseOptions.image)).toBeUndefined();
  });

  it("does not retain additional image volumes", async () => {
    const { provider, calls, otherMount } = runtime();
    const seed = await provider().create({ privateWorkspace: "prepare" });
    await seed.freeze!();
    otherMount();
    expect(await seed.retainPrepared!(key)).toBe(false);
    expect(calls.some(({ args }) => args[0] === "create")).toBe(false);
  });

  it("never refreshes age on a hit and rejects an expired volume before the next sweep", async () => {
    const { provider, calls } = runtime();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const seed = await provider().create({ privateWorkspace: "prepare" });
      await seed.freeze!();
      expect(await seed.retainPrepared!(key)).toBe(true);
      clock.mockReturnValue(999 + policy.ttlMs);
      const restored = await provider().restorePrepared!(key, baseOptions.image);
      expect(await restored!.retainPrepared!(key)).toBe(true);
      clock.mockReturnValue(1000 + policy.ttlMs);
      expect(await provider().restorePrepared!(key, baseOptions.image)).toBeUndefined();
      expect(await provider().cleanup(0)).toBe(1);
      expect(calls.at(-1)?.args).toEqual(["rm", "--volumes", restored!.id]);
    } finally {
      clock.mockRestore();
    }
  });

  it("evicts older duplicates and excess preparations without touching other factories or running containers", async () => {
    const { provider, calls, extend } = runtime();
    const seed = await provider().create({ privateWorkspace: "prepare" });
    await seed.freeze!();
    expect(await seed.retainPrepared!(key)).toBe(true);
    const line = (suffix: string, age: number, hash: string, factory = "one", state = "created") =>
      "af-sbx-" +
      suffix.repeat(16) +
      "|" +
      installed +
      "|" +
      state +
      "|" +
      JSON.stringify({
        "agent-factory.prepared-v1": factory,
        "agent-factory.prepared-key": hash.repeat(64),
        "agent-factory.created-at": String(Date.now() - age),
      });
    extend([
      line("1", 1000, "a"),
      line("2", 2000, "a"),
      line("3", 3000, "b"),
      line("4", 4000, "c", "other"),
      line("5", 5000, "d", "one", "running"),
      line("6", 6000, "e").replace(/\{.*$/, "{malformed"),
    ]);
    expect(await provider().cleanup(0)).toBe(2);
    expect(calls.at(-1)?.args).toEqual([
      "rm",
      "--volumes",
      "af-sbx-" + "2".repeat(16),
      "af-sbx-" + "3".repeat(16),
    ]);
  });
});

describe("private test services", () => {
  const signal = new AbortController().signal;

  it("only joins the private network, with bounded resources and fresh credentials", async () => {
    const { calls, spawn } = harness();
    const provider = createDockerSandboxProvider({
      ...baseOptions,
      spawn,
      factoryId: "first",
      network: "shared",
      env: { DATABASE_URL: "real-db" },
      volumes: ["shared:/shared"],
    });
    const ordinary = await provider.create({});
    expect("startServices" in ordinary).toBe(false);
    await ordinary.destroy();
    const seed = await provider.create({
      privateWorkspace: "prepare",
      labels: {
        "agent-factory.task": "task",
        "agent-factory.worker": "worker",
        "agent-factory.service-parent": "fake",
      },
    });
    const env = await seed.startServices!(["postgres", "redis", "redis"], signal);
    const runs = calls.filter((c) => c.args.includes("container:" + seed.id));
    expect(runs).toHaveLength(2);
    for (const { args } of runs) {
      expect(args).toEqual(
        expect.arrayContaining([
          "--read-only",
          "--tmpfs",
          "--http-proxy=false",
          "--cpus",
          "--memory",
          "--pids-limit",
          "agent-factory=first",
          "agent-factory.task=task",
          "agent-factory.worker=worker",
          "agent-factory.service-parent=" + seed.id,
          "agent-factory.private=true",
        ]),
      );
      expect(args[args.indexOf("--network") + 1]).toBe("container:" + seed.id);
      expect(args[args.indexOf("--cap-drop") + 1]).toBe("ALL");
      expect(args[args.indexOf("--security-opt") + 1]).toBe("no-new-privileges");
      expect(args.join(" ")).not.toMatch(
        /--volume|--mount|--publish|--privileged|\bshared\b|real-db|fake/,
      );
      expect(args.join(" ")).not.toContain(env.PGPASSWORD);
    }
    expect(runs[0]!.args).toContain("docker.io/library/postgres:17");
    expect(runs[0]!.env.POSTGRES_PASSWORD).toBe(env.PGPASSWORD);
    expect(runs[1]!.args).toContain("docker.io/library/redis:7-alpine");
    expect(env.PGPASSWORD).toBeTruthy();
    expect(env.TEST_DATABASE_URL).toBe(
      "postgres://af:" + env.PGPASSWORD + "@127.0.0.1:5432/postgres",
    );
    expect(env.DATABASE_URL).toBe(env.TEST_DATABASE_URL);
    expect(env.ConnectionStrings__DefaultConnection).toContain("Password=" + env.PGPASSWORD);
    expect(env.TEST_REDIS_URL).toBe(env.REDIS_URL);
    expect(env.ConnectionStrings__Redis).toBe("127.0.0.1:6379");
    expect(env.TEST_REDIS_CONNECTION_STRING).toBe(env.ConnectionStrings__Redis);
    expect(env.TEST_POSTGRESQL_URL).toBe(env.DATABASE_URL);
    expect(env.TEST_PGHOST).toBe(env.POSTGRES_HOST);
    expect(env.TEST_REDIS_PORT).toBe(env.REDIS_PORT);
    expect(calls.some((c) => c.args.at(-1)?.includes("SELECT 1"))).toBe(true);
    expect(calls.some((c) => c.args.at(-1)?.includes("PONG"))).toBe(true);
    await seed.freeze!();
    await expect(seed.startServices!(["postgres"], signal)).rejects.toThrow(/fresh private/);
    expect(calls.slice(-3).map((c) => c.args[0])).toEqual(["rm", "rm", "kill"]);
    await seed.destroy();
    const next = await provider.create({ privateWorkspace: "prepare" });
    expect((await next.startServices!(["postgres"], signal)).PGPASSWORD).not.toBe(env.PGPASSWORD);
    await next.destroy();
  });

  it.each(["startup", "readiness", "cancellation"])(
    "cleans both children on a partial %s failure",
    async (failure) => {
      const stop = new AbortController();
      const { calls, spawn } = harness(({ args }, child) => {
        const redis = args.some((a) => a.endsWith("-redis"));
        if (redis && args[0] === "run" && failure === "startup") return child.finish(1);
        if (redis && args[0] === "exec") {
          if (failure === "cancellation") stop.abort();
          return child.finish(1);
        }
        child.finish(0);
      });
      const box = await createDockerSandboxProvider({ ...baseOptions, spawn }).create({
        privateWorkspace: "prepare",
      });
      await expect(box.startServices!(["postgres", "redis"], stop.signal)).rejects.toThrow(
        failure === "startup"
          ? /start redis/
          : failure === "readiness"
            ? /did not become ready/
            : /abort/i,
      );
      const removed = () => calls.filter((c) => c.args[0] === "rm").map((c) => c.args);
      expect(removed()).toEqual(
        ["postgres", "redis"].map((service) => ["rm", "-f", "--volumes", box.id + "-" + service]),
      );
      await Promise.all([box.destroy(), box.destroy()]);
      expect(removed()).toHaveLength(3);
      expect(removed().at(-1)?.at(-1)).toBe(box.id);
    },
  );

  it("rejects arbitrary services and refuses a destroyed sandbox", async () => {
    const { calls, spawn } = harness();
    const provider = createDockerSandboxProvider({ ...baseOptions, spawn });
    const box = await provider.create({ privateWorkspace: "prepare" });
    await expect(box.startServices!(["custom" as never], signal)).rejects.toThrow(/Unsupported/);
    await box.destroy();
    await expect(box.startServices!(["redis"], signal)).rejects.toThrow(/fresh private/);
    expect(calls.filter((c) => c.args[0] === "run")).toHaveLength(1);
  });

  it("sweeps dependent containers before their owner, preserving active leases", async () => {
    const { calls, spawn } = harness(({ args }, child) => {
      if (args[0] === "ps") return child.finish(0, "parent\npostgres\nlive\nredis\n");
      if (args[0] === "inspect")
        return child.finish(
          0,
          JSON.stringify({
            "agent-factory.task": args.at(-1) === "live" ? "keep" : "gone",
            ...(args.at(-1) === "parent" ? {} : { "agent-factory.service-parent": "parent" }),
          }),
        );
      child.finish(0);
    });
    expect(
      await cleanupOrphans({
        spawn,
        olderThanMs: 0,
        abandoned: (labels) => labels["agent-factory.task"] === "gone",
      }),
    ).toBe(3);
    expect(calls.filter((c) => c.args[0] === "rm").map((c) => c.args.at(-1))).toEqual([
      "postgres",
      "redis",
      "parent",
    ]);
  });
});
