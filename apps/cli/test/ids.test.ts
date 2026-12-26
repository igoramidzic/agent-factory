import type { AgentFactoryClient } from "@af/client";
import { makeTask } from "@af/client/testing";
import { describe, expect, it, vi } from "vitest";
import { resolveTaskId } from "../src/ids";
import { UsageError } from "../src/errors";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "aaaaaabb-2222-4222-8222-222222222222";
const C = "cccccccc-3333-4333-8333-333333333333";

function clientWith(ids: string[]) {
  const listTasks = vi.fn(() => Promise.resolve({ tasks: ids.map((id) => makeTask({ id })) }));
  return { client: { listTasks } as unknown as AgentFactoryClient, listTasks };
}

describe("resolveTaskId", () => {
  it("passes full UUIDs through without calling the API", async () => {
    const { client, listTasks } = clientWith([]);
    expect(await resolveTaskId(client, A.toUpperCase())).toBe(A);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it("resolves a unique prefix", async () => {
    const { client } = clientWith([A, C]);
    expect(await resolveTaskId(client, "cccccc")).toBe(C);
    expect(await resolveTaskId(client, "AAAAAAAA-11")).toBe(A);
  });

  it("rejects ambiguous and unknown prefixes", async () => {
    const { client } = clientWith([A, B]);
    await expect(resolveTaskId(client, "aaaaaa")).rejects.toThrow(/ambiguous/);
    await expect(resolveTaskId(client, "dddddd")).rejects.toThrow(/No task matches/);
  });

  it("requires at least 6 characters and a hex shape", async () => {
    const { client } = clientWith([A]);
    await expect(resolveTaskId(client, "aaaaa")).rejects.toBeInstanceOf(UsageError);
    await expect(resolveTaskId(client, "aaaaa")).rejects.toThrow(/too short/);
    await expect(resolveTaskId(client, "not-an-id")).rejects.toBeInstanceOf(UsageError);
  });
});
