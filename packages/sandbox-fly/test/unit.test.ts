import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFlySandboxProvider, parseMemoryMb } from "../src";
import { createFakeFly } from "./fake-fly";
import type { FakeFly } from "./fake-fly";

const APP = "af-sandboxes";
const HELPER = fileURLToPath(new URL("../src/helper.sh", import.meta.url));
const run = promisify(execFile);

function providerFor(
  fake: FakeFly,
  extra: Partial<Parameters<typeof createFlySandboxProvider>[0]> = {},
) {
  return createFlySandboxProvider({
    token: "FlyV1 secret-token",
    app: APP,
    image: "img:1",
    workdir: fake.workdir,
    fetch: fake.fetch,
    sleep: () => Promise.resolve(),
    ...extra,
  });
}

// The whole contract, with the helper script really running, on a fake API. A short
// poll window makes ordinary commands take the waiting path too.
const contractFake = createFakeFly(APP);
describeSandboxContract("Fly adapter on a fake API", {
  provider: () => providerFor(contractFake, { pollMs: 500 }),
  longCommandSeconds: 2,
});

describe("requests", () => {
  let fake: FakeFly;
  beforeEach(() => {
    fake = createFakeFly(APP);
  });
  afterEach(async () => {
    await fake.close();
  });

  it("creates a Machine with no env, the helper file and factory metadata", async () => {
    const provider = providerFor(fake, { region: "iad", cpus: 4, memoryMb: 4096 });
    const sandbox = await provider.create({
      image: "custom:2",
      labels: { task: "t1", agent_factory: "0" },
    });
    const create = fake.requests[0];
    expect(create).toMatchObject({
      method: "POST",
      path: `/v1/apps/${APP}/machines`,
      authorization: "Bearer FlyV1 secret-token",
    });
    expect(create?.body?.region).toBe("iad");
    const config = create?.body?.config as Record<string, unknown>;
    expect(config).toMatchObject({
      image: "custom:2",
      init: { exec: ["sleep", "infinity"] },
      guest: { cpu_kind: "shared", cpus: 4, memory_mb: 4096 },
      restart: { policy: "no" },
      auto_destroy: true,
      metadata: { task: "t1", agent_factory: "1" },
    });
    expect(config).not.toHaveProperty("env");
    expect(config).not.toHaveProperty("services");
    expect((config.files as unknown[]).length).toBe(1);
    expect(fake.requests.map((r) => r.path.split("/").pop()?.split("?")[0])).toEqual([
      "machines",
      "wait",
      "exec",
    ]);
    await sandbox.destroy();
  });

  it("keeps per-command env and stdin out of the command line", async () => {
    const sandbox = await providerFor(fake).create({});
    fake.requests.length = 0;
    const result = await sandbox.exec('printf %s "$TOKEN"; cat', {
      env: { TOKEN: "hunter2\n" },
      stdin: "in",
    });
    expect(result.stdout).toBe("hunter2\nin");
    const exec = fake.requests[0];
    expect(JSON.stringify(exec?.body?.command)).not.toContain("hunter2");
    expect(String(exec?.body?.stdin)).not.toContain("hunter2");
    expect(fake.requests.length).toBe(1);
    await expect(sandbox.exec("true", { env: { "BAD-NAME": "x" } })).rejects.toThrow(
      /Invalid environment variable name/,
    );
  });

  it("retries when rate limited, without running the command twice", async () => {
    const sandbox = await providerFor(fake).create({});
    let refused = 0;
    fake.intercept = (request) => {
      if (request.path.endsWith("/exec") && refused < 2) {
        refused++;
        return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
      }
      return undefined;
    };
    await sandbox.exec("echo run >> counter");
    expect(refused).toBe(2);
    expect((await sandbox.exec("wc -l < counter")).stdout.trim()).toBe("1");
  });

  it("shrinks its pieces when Fly says a reply or request is too large", async () => {
    const sandbox = await providerFor(fake, { maxOutputBytes: 300_000 }).create({});
    // Refuse anything that moves more than ~64 KiB in either direction.
    fake.intercept = (request) => {
      if (!request.path.endsWith("/exec")) return undefined;
      const command = request.body?.command as string[];
      const verb = command[2];
      const asked =
        verb === "read" || verb === "get"
          ? Number(command.at(-1))
          : verb === "start" || verb === "wait"
            ? Number(command[5])
            : verb === "put"
              ? String(request.body?.stdin).length
              : 0;
      if (asked <= 90_000) return undefined;
      return new Response(
        JSON.stringify({
          error: "too large",
          status: verb === "put" ? "exec_request_too_large" : "exec_output_too_large",
        }),
        { status: 413 },
      );
    };
    const text = "0123456789".repeat(40_000);
    await sandbox.writeFile("big.txt", text);
    expect(Buffer.from(await sandbox.readFile("big.txt")).toString()).toBe(text);
    const result = await sandbox.exec("cat big.txt");
    expect(result.stdout).toBe(text.slice(-300_000));
  });

  it("keeps a job's output while it is read, even if another command starts meanwhile", async () => {
    // Too big to come back inline (256 KiB), so it is read back in pieces.
    const sandbox = await providerFor(fake, { maxOutputBytes: 1_000_000 }).create({});
    const text = "0123456789".repeat(60_000);
    await sandbox.writeFile("big.txt", text);
    await sandbox.exec("true"); // something finished, for the next start to purge
    let side: Promise<unknown> | null = null;
    fake.intercept = async (request) => {
      const command = request.body?.command as string[] | undefined;
      if (side || command?.[2] !== "read") return undefined;
      // A second command (a sampler, say) starts and finishes between two pieces.
      side = sandbox.exec("echo side");
      await side;
      return undefined;
    };
    const result = await sandbox.exec("cat big.txt");
    expect(side).not.toBeNull();
    expect(result.stdout).toBe(text);
  });

  it("asks again when Fly cuts off a wait, since the job runs on", async () => {
    const sandbox = await providerFor(fake, { pollMs: 200 }).create({});
    let cutOffs = 2;
    fake.intercept = (request) => {
      const command = request.body?.command as string[] | undefined;
      if (!request.path.endsWith("/exec") || command?.[2] !== "wait" || cutOffs <= 0) {
        return undefined;
      }
      cutOffs--;
      return new Response(JSON.stringify({ error: "deadline exceeded" }), { status: 408 });
    };
    const result = await sandbox.exec("sleep 1; echo done");
    expect(cutOffs).toBe(0);
    expect(result).toMatchObject({ exitCode: 0, stdout: "done\n" });
  });

  it("follows a job whose start Fly cut off after it began", async () => {
    let cutOff = false;
    // Serve the request (the job really starts), then answer as Fly does past 65 s.
    const fetchCuttingStart: typeof fetch = async (input, init) => {
      const response = await fake.fetch(input, init);
      const body = typeof init?.body === "string" ? init.body : "";
      if (!cutOff && body.includes('"start"')) {
        cutOff = true;
        return new Response(JSON.stringify({ error: "deadline exceeded" }), { status: 408 });
      }
      return response;
    };
    const sandbox = await providerFor(fake, { pollMs: 200, fetch: fetchCuttingStart }).create({});
    const result = await sandbox.exec("sleep 1; echo started");
    expect(cutOff).toBe(true);
    expect(result).toMatchObject({ exitCode: 0, stdout: "started\n" });
  });

  it("says so when a start Fly cut off never began", async () => {
    const sandbox = await providerFor(fake, { pollMs: 200 }).create({});
    fake.intercept = (request) => {
      const command = request.body?.command as string[] | undefined;
      return request.path.endsWith("/exec") && command?.[2] === "start"
        ? new Response(JSON.stringify({ error: "deadline exceeded" }), { status: 408 })
        : undefined;
    };
    await expect(sandbox.exec("echo never")).rejects.toThrow(/did not start/);
  });

  it("gives up on a sandbox whose waits Fly keeps cutting off", async () => {
    const sandbox = await providerFor(fake, { pollMs: 200 }).create({});
    fake.intercept = (request) => {
      const command = request.body?.command as string[] | undefined;
      return request.path.endsWith("/exec") && command?.[2] === "wait"
        ? new Response(JSON.stringify({ error: "deadline exceeded" }), { status: 408 })
        : undefined;
    };
    await expect(sandbox.exec("sleep 5")).rejects.toThrow(/did not run "wait"/);
  });

  it("reports a Machine that is not running", async () => {
    const sandbox = await providerFor(fake).create({});
    fake.intercept = (request) =>
      request.path.endsWith("/exec")
        ? new Response(JSON.stringify({ error: "machine not running" }), { status: 412 })
        : undefined;
    await expect(sandbox.exec("true")).rejects.toThrow(/machine not running/);
    await expect(sandbox.readFile("x")).rejects.toThrow(/Cannot read .*machine not running/);
  });

  it("destroys the Machine when it cannot be prepared", async () => {
    fake.intercept = (request) =>
      request.path.endsWith("/exec")
        ? new Response(JSON.stringify({ error: "boom" }), { status: 412 })
        : undefined;
    await expect(providerFor(fake).create({})).rejects.toThrow(/Could not prepare sandbox/);
    expect(fake.machines.size).toBe(0);
  });

  it("cleanup never deletes Machines the factory did not create", async () => {
    const provider = providerFor(fake);
    await provider.create({});
    fake.machines.set("foreign", {
      id: "foreign",
      dir: "/nonexistent",
      config: { image: "x", metadata: { owner: "someone-else" } },
      files: new Map(),
    });
    // A server that ignores the metadata filter.
    fake.intercept = (request) =>
      request.method === "GET" && request.path.includes("metadata.")
        ? new Response(
            JSON.stringify([...fake.machines.values()].map(({ id, config }) => ({ id, config }))),
            { status: 200 },
          )
        : undefined;
    expect(await provider.cleanup(0)).toBe(1);
    expect([...fake.machines.keys()]).toEqual(["foreign"]);
  });
});

describe("cleanup with an owner check", () => {
  it("removes a young Machine only when its owner is gone", async () => {
    const fake = createFakeFly(APP);
    const provider = providerFor(fake);
    const kept = await provider.create({ labels: { owner: "alive" } });
    const dropped = await provider.create({ labels: { owner: "gone" } });
    const asked: Array<Record<string, string>> = [];
    const removed = await provider.cleanup(60 * 60_000, (labels) => {
      asked.push({ ...labels });
      return labels.owner === "gone";
    });
    expect(removed).toBe(1);
    expect([...fake.machines.keys()]).toEqual([kept.id]);
    expect(fake.machines.has(dropped.id)).toBe(false);
    expect(asked).toEqual([{ owner: "alive" }, { owner: "gone" }]);
    await kept.destroy();
    await fake.close();
  });
});

describe("starting", () => {
  it("waits while Fly does not know a Machine it is still placing", async () => {
    const fake = createFakeFly("af-test");
    const provider = createFlySandboxProvider({
      token: "FlyV1 secret-token",
      app: "af-test",
      image: "x",
      workdir: fake.workdir,
      fetch: fake.fetch,
      sleep: () => Promise.resolve(),
    });
    let misses = 3;
    fake.intercept = (request) =>
      request.path.includes("/wait") && misses-- > 0
        ? new Response(JSON.stringify({ error: "machine not found" }), { status: 404 })
        : undefined;
    const sandbox = await provider.create({});
    expect((await sandbox.exec("echo up")).stdout).toBe("up\n");
    await sandbox.destroy();
    await fake.close();
  });
});

describe("standby Machines", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("keeps a stopped Machine ready and starts it as the next sandbox", async () => {
    const fake = createFakeFly(APP);
    try {
      const provider = providerFor(fake, { standby: 1 });
      await provider.cleanup(60_000);
      await settle();
      const [standby] = [...fake.machines.values()];
      expect(standby).toMatchObject({ state: "stopped" });
      expect(standby?.config.metadata?.agent_factory).toBeUndefined();
      // The sweep does not take a standby for an orphan, however old it is.
      expect(await provider.cleanup(0)).toBe(0);
      await settle();
      expect(fake.machines.size).toBe(1);

      fake.requests.length = 0;
      const sandbox = await provider.create({ labels: { task: "t1" } });
      expect(sandbox.id).toContain(standby?.id);
      expect(standby).toMatchObject({ state: "started" });
      expect(standby?.config).toMatchObject({
        auto_destroy: true,
        metadata: { agent_factory: "1", task: "t1" },
      });
      expect(standby?.config.metadata?.agent_factory_standby).toBeUndefined();
      expect((await sandbox.exec("echo hi")).stdout.trim()).toBe("hi");
      // Another takes its place for the next task.
      await settle();
      expect([...fake.machines.values()].map((machine) => machine.state).sort()).toEqual([
        "started",
        "stopped",
      ]);
    } finally {
      await fake.close();
    }
  });

  it("makes a new Machine when the standby is for another image or cannot be taken", async () => {
    const fake = createFakeFly(APP);
    try {
      const provider = providerFor(fake, { standby: 1 });
      await provider.cleanup(60_000);
      await settle();
      const [standby] = [...fake.machines.keys()];
      const custom = await provider.create({ image: "custom:2" });
      expect(custom.id).not.toContain(standby);

      fake.intercept = (request) =>
        request.path.endsWith("/lease") && request.method === "POST"
          ? new Response(JSON.stringify({ error: "lease held" }), { status: 409 })
          : undefined;
      const fresh = await provider.create({});
      expect(fresh.id).not.toContain(standby);
      expect(fake.machines.get(standby ?? "")?.state).toBe("stopped");
    } finally {
      await fake.close();
    }
  });

  it("replaces a standby made for another size and removes them all when turned off", async () => {
    const fake = createFakeFly(APP);
    try {
      await providerFor(fake, { standby: 1, cpus: 2 }).cleanup(60_000);
      await settle();
      const [old] = [...fake.machines.keys()];
      await providerFor(fake, { standby: 1, cpus: 8 }).cleanup(60_000);
      await settle();
      expect(fake.machines.size).toBe(1);
      expect(fake.machines.has(old ?? "")).toBe(false);
      await providerFor(fake).cleanup(60_000);
      await settle();
      expect(fake.machines.size).toBe(0);
    } finally {
      await fake.close();
    }
  });
});

describe("image store", () => {
  it("names images in the sandbox app's repository and finds them in the registry", async () => {
    const fake = createFakeFly("af-test");
    const provider = createFlySandboxProvider({
      token: "FlyV1 secret-token",
      app: "af-test",
      image: "x",
      fetch: fake.fetch,
    });
    const known = "registry.fly.io/af-test:env-abc123";
    fake.intercept = (request) =>
      request.method === "HEAD"
        ? new Response(null, { status: request.path.endsWith("/env-abc123") ? 200 : 404 })
        : undefined;
    expect(await provider.images?.find("abc123")).toBe(known);
    expect(await provider.images?.find("other")).toBeNull();
    expect(await provider.images?.pushTarget("abc123")).toEqual({
      ref: known,
      registry: "registry.fly.io",
      username: "x",
      password: "FlyV1 secret-token",
    });
    expect(fake.requests.at(-1)?.path).toBe("/v2/af-test/manifests/env-other");
    await fake.close();
  });
});

describe("parseMemoryMb", () => {
  it("reads sizes and rounds up to a multiple of 256", () => {
    expect(parseMemoryMb("3g")).toBe(3072);
    expect(parseMemoryMb("512m")).toBe(512);
    expect(parseMemoryMb("1000")).toBe(1024);
    expect(parseMemoryMb("0.1g")).toBe(256);
    expect(() => parseMemoryMb("lots")).toThrow(/memory size/);
  });
});

describe("helper", () => {
  it("stops waiting on the clock when the Machine is too busy to keep count", async () => {
    const dir = await mkdtemp(join(tmpdir(), "af-helper-"));
    try {
      // A `sleep` that takes five times as long, as on a loaded Machine.
      await writeFile(join(dir, "sleep"), "#!/bin/sh\nexec /bin/sleep 0.5\n", { mode: 0o755 });
      // A job that has started and not finished.
      await mkdir(join(dir, "jobs", "busy-job"), { recursive: true });
      const started = Date.now();
      // 2 s by the clock; counting slow sleeps alone would take 10 s.
      const { stdout } = await run("/bin/bash", [HELPER, "wait", "busy-job", "20", "100"], {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          AF_SANDBOX_JOBS: join(dir, "jobs"),
        },
      });
      expect(stdout.trim()).toBe("running");
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
