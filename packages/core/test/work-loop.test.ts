import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWorkLoop, workOff } from "../src/work-loop";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** One piece of work, due after so many milliseconds. */
function setup(due: number, locked = 0) {
  const at = Date.now() + due;
  let left = 1;
  const claim = vi.fn(async () => {
    if (!left || Date.now() < at + locked) return null;
    left--;
    return "piece";
  });
  const work = vi.fn(async () => {});
  const failed = vi.fn();
  const loop = startWorkLoop({
    claim,
    work,
    failed,
    atOnce: 1,
    tickMs: 15_000,
    dueIn: async () => (left ? at - Date.now() : null),
  });
  return { claim, work, failed, loop };
}

describe("the work loop", () => {
  it("starts a piece when it is due, and not at the next tick", async () => {
    const { claim, work, loop } = setup(4000);
    await vi.advanceTimersByTimeAsync(3999);
    expect(work).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("is on time for a piece that is due only after the next tick", async () => {
    const { work, loop } = setup(19_000);
    await vi.advanceTimersByTimeAsync(18_999);
    expect(work).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("asks with pauses for a piece that someone else holds", async () => {
    const { claim, work, loop } = setup(0, 1000);
    await vi.advanceTimersByTimeAsync(1100);
    expect(work).toHaveBeenCalledTimes(1);
    expect(claim.mock.calls.length).toBeLessThan(15);
    await loop.stop();
  });

  it("starts nothing more once it is stopped", async () => {
    const { work, loop } = setup(4000);
    await vi.advanceTimersByTimeAsync(1000);
    await loop.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(work).not.toHaveBeenCalled();
  });

  it("goes on with its ticks when it cannot tell what is due", async () => {
    const work = vi.fn(async () => {});
    const failed = vi.fn();
    const claim = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
    const loop = startWorkLoop({
      claim,
      work,
      failed,
      atOnce: 1,
      tickMs: 15_000,
      dueIn: () => Promise.reject(new Error("away")),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(failed).toHaveBeenCalledTimes(1);
    claim.mockResolvedValueOnce("piece");
    await vi.advanceTimersByTimeAsync(14_000);
    expect(work).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("goes by how many may run at once now", async () => {
    let places = 3;
    const running: (() => void)[] = [];
    const loop = startWorkLoop({
      claim: async () => "piece",
      work: () => new Promise<void>((resolve) => void running.push(resolve)),
      failed: vi.fn(),
      atOnce: () => places,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(running).toHaveLength(3);
    places = 2;
    running[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(running).toHaveLength(3);
    running[1]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(running).toHaveLength(4);
    for (const end of running) end();
    places = 0;
    await loop.stop();
  });
});

describe("working off what waits", () => {
  it("stops the loop once nothing waits or runs any more", async () => {
    vi.useRealTimers();
    const loop = { wake: vi.fn(), stop: vi.fn(async () => {}) };
    const open = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    await workOff(loop, { open, stopped: new AbortController().signal, everyMs: 1 });
    expect(open).toHaveBeenCalledTimes(2);
    expect(loop.stop).toHaveBeenCalledOnce();
  });

  it("stops the loop when it cannot tell, and says why", async () => {
    vi.useRealTimers();
    const loop = { wake: vi.fn(), stop: vi.fn(async () => {}) };
    const open = vi.fn().mockRejectedValue(new Error("The database is gone."));
    const stopped = new AbortController().signal;
    await expect(workOff(loop, { open, stopped })).rejects.toThrow("The database is gone.");
    expect(loop.stop).toHaveBeenCalledOnce();
  });
});
