import { LocalSandboxProvider } from "@af/core/testing";
import { TASK_LABEL, type SandboxSpec } from "@af/core";
import { describe, expect, it } from "vitest";
import { WORKER_LABEL, abandonedWhenUnleased, labelledByWorker } from "../src/sandboxes";

describe("labelledByWorker", () => {
  it("adds the worker to every sandbox's labels and keeps the rest", async () => {
    const inner = new LocalSandboxProvider();
    const seen: SandboxSpec[] = [];
    const original = inner.create.bind(inner);
    inner.create = (spec?: SandboxSpec) => {
      seen.push(spec ?? {});
      return original();
    };
    const provider = labelledByWorker(inner, "w-1");
    const sandbox = await provider.create({ image: "img", labels: { [TASK_LABEL]: "t-1" } });
    expect(seen).toEqual([
      { image: "img", labels: { [TASK_LABEL]: "t-1", [WORKER_LABEL]: "w-1" } },
    ]);
    expect(provider.id).toBe("local");
    await sandbox.destroy();
  });
});

describe("abandonedWhenUnleased", () => {
  const leases = new Set(["t-live w-live"]);
  const store = {
    holdsLease: (task: string, worker: string) => Promise.resolve(leases.has(`${task} ${worker}`)),
  };
  const abandoned = abandonedWhenUnleased(store, 60_000);

  it("keeps a sandbox whose worker still holds its task", async () => {
    expect(await abandoned({ [TASK_LABEL]: "t-live", [WORKER_LABEL]: "w-live" }, 120_000)).toBe(
      false,
    );
  });

  it("drops a sandbox of a worker that lost its task, even to a retry of the same task", async () => {
    expect(await abandoned({ [TASK_LABEL]: "t-live", [WORKER_LABEL]: "w-dead" }, 120_000)).toBe(
      true,
    );
    expect(await abandoned({ [TASK_LABEL]: "t-done", [WORKER_LABEL]: "w-live" }, 120_000)).toBe(
      true,
    );
  });

  it("leaves young sandboxes alone, and unlabelled ones to the age limit", async () => {
    expect(await abandoned({ [TASK_LABEL]: "t-done", [WORKER_LABEL]: "w-dead" }, 30_000)).toBe(
      false,
    );
    expect(await abandoned({ [TASK_LABEL]: "t-done" }, 120_000)).toBeUndefined();
    expect(await abandoned({}, 120_000)).toBeUndefined();
  });
});
