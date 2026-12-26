import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { holdChat, LEASE_MS } from "../src/chat-lease";

beforeEach(() => void vi.useFakeTimers());

function hold(answers: {
  owned?: boolean;
  cancelRequested?: boolean;
  heartbeat?: () => Promise<never>;
  stopped?: Promise<boolean>;
  written?: boolean;
}) {
  const { owned = true, cancelRequested = false, written = true } = answers;
  const never = new Promise<boolean>(() => {});
  const store = {
    heartbeat: vi.fn(answers.heartbeat ?? (async () => ({ owned, cancelRequested }))),
    // As in the store, watching ends with the signal it was given.
    waitForCancel: vi.fn((_task: string, _worker: string, signal: AbortSignal) =>
      Promise.race([
        answers.stopped ?? never,
        new Promise<boolean>((resolve) => {
          signal.addEventListener("abort", () => resolve(false));
        }),
      ]),
    ),
    writeConversation: vi.fn(async () => written),
  };
  const stop = new AbortController();
  const warn = vi.fn();
  const lease = holdChat(store, "chat", "worker", stop.signal, warn);
  onTestFinished(async () => {
    await lease.release();
    vi.useRealTimers();
  });
  return { lease, store, stop, warn };
}

it("keeps the chat with a heartbeat until it is released", async () => {
  const { lease, store, warn } = hold({});
  await vi.advanceTimersByTimeAsync(LEASE_MS);
  expect(store.heartbeat).toHaveBeenCalledTimes(3);
  expect(store.heartbeat).toHaveBeenCalledWith("chat", "worker", LEASE_MS);
  expect(lease.signal.aborted).toBe(false);
  await lease.release();
  await vi.advanceTimersByTimeAsync(LEASE_MS);
  expect(store.heartbeat).toHaveBeenCalledTimes(3);
  expect(warn).not.toHaveBeenCalled();
});

it.each([
  ["another worker has the chat", { owned: false }],
  ["the heartbeat finds that it was stopped", { cancelRequested: true }],
  ["the database does not answer the heartbeat", { heartbeat: () => Promise.reject(Error()) }],
])("ends the turn when %s", async (_, answers) => {
  const { lease } = hold(answers);
  expect(lease.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(LEASE_MS / 3);
  expect(lease.signal.aborted).toBe(true);
});

it("ends the turn at once when the requester or the service stops it", async () => {
  const { lease } = hold({ stopped: Promise.resolve(true) });
  await vi.advanceTimersByTimeAsync(0);
  expect(lease.signal.aborted).toBe(true);
  const other = hold({});
  other.stop.abort();
  expect(other.lease.signal.aborted).toBe(true);
});

it("goes on when only the notice of a stop cannot be watched", async () => {
  const { lease, warn } = hold({ stopped: Promise.reject(new Error("no connection")) });
  await vi.advanceTimersByTimeAsync(LEASE_MS / 3);
  expect(warn).toHaveBeenCalledOnce();
  expect(lease.signal.aborted).toBe(false);
});

it("passes on what the store answered, except that the chat is no longer the worker's", async () => {
  const { lease } = hold({});
  await lease.record({ kind: "delta", text: "Hello" });
  expect(await lease.kept(Promise.resolve({ refused: "full" as const }))).toEqual({
    refused: "full",
  });
  const lost = lease.kept(Promise.resolve({ refused: "lease" as const }));
  await expect(lost).rejects.toMatchObject({ name: "AbortError" });
  expect(lease.signal.aborted).toBe(true);

  const refused = hold({ written: false }).lease;
  await expect(refused.record({ kind: "delta", text: "Late" })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(refused.signal.aborted).toBe(true);
});
