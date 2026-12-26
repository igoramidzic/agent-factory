import { ApiError } from "@af/client";
import { makeTask } from "@af/client/testing";
import { describe, expect, it, vi } from "vitest";
import { UsageError } from "../src/errors";
import { deleteStopped, parseAge } from "../src/program";

describe("parseAge", () => {
  it("reads minutes, hours, days and weeks", () => {
    expect(parseAge("90m")).toBe(90 * 60_000);
    expect(parseAge("12h")).toBe(12 * 3_600_000);
    expect(parseAge("7d")).toBe(7 * 86_400_000);
    expect(parseAge("2W")).toBe(14 * 86_400_000);
  });

  it("rejects anything else", () => {
    expect(() => parseAge("soon")).toThrow(UsageError);
    expect(() => parseAge("7")).toThrow(UsageError);
  });
});

describe("deleteStopped", () => {
  const running = new ApiError(409, "conflict", "task is running");

  it("deletes a stopped task directly", async () => {
    const client = {
      deleteTask: vi.fn(() => Promise.resolve()),
      cancel: vi.fn(),
      getTask: vi.fn(),
    };
    await deleteStopped(client, "t1");
    expect(client.deleteTask).toHaveBeenCalledTimes(1);
    expect(client.cancel).not.toHaveBeenCalled();
  });

  it("cancels a running task, waits for it to stop, then deletes it", async () => {
    const deleteTask = vi.fn<(id: string) => Promise<void>>();
    deleteTask.mockRejectedValueOnce(running).mockResolvedValue();
    const getTask = vi
      .fn()
      .mockResolvedValueOnce(makeTask({ status: "running" }))
      .mockResolvedValue(makeTask({ status: "cancelled" }));
    const client = {
      deleteTask,
      cancel: vi.fn(() => Promise.resolve(makeTask({ status: "running" }))),
      getTask,
    };
    await deleteStopped(client, "t1", { tries: 5, delayMs: 1 });
    expect(client.cancel).toHaveBeenCalledWith("t1");
    expect(getTask).toHaveBeenCalledTimes(2);
    expect(deleteTask).toHaveBeenCalledTimes(2);
  });

  it("gives up when the task never stops, and passes other errors on", async () => {
    const client = {
      deleteTask: vi.fn(() => Promise.reject(running)),
      cancel: vi.fn(() => Promise.resolve(makeTask({ status: "running" }))),
      getTask: vi.fn(() => Promise.resolve(makeTask({ status: "running" }))),
    };
    await expect(deleteStopped(client, "t1", { tries: 2, delayMs: 1 })).rejects.toThrow(
      "still stopping",
    );

    const missing = new ApiError(404, "not_found", "No such task.");
    await expect(
      deleteStopped({ ...client, deleteTask: vi.fn(() => Promise.reject(missing)) }, "t1"),
    ).rejects.toBe(missing);
  });
});
