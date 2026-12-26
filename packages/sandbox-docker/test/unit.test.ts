import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { cleanupOrphans, createDockerSandboxProvider } from "../src";
import type { ChildLike, SpawnFn } from "../src";
import { TailBuffer } from "../src/process";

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
    expect(await provider.cleanup(0)).toBe(0);
    const listings = calls.filter((call) => call.args[0] === "ps");
    expect(listings).toHaveLength(1);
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
