import { randomUUID } from "node:crypto";
import { initialState, type FactoryConfig, type Task } from "@af/core";
import { expect } from "vitest";
import type { PgStore } from "../src/index";
import type { TestDatabase } from "../src/testing";

export async function seedUser(db: TestDatabase, email: string, isAdmin = false) {
  return db.store.upsertUser({ email, displayName: email.split("@")[0]!, isAdmin, scmLogins: {} });
}

/** A queued chat without a repository. */
export async function seedTask(db: TestDatabase, requesterId: string, title = "task") {
  return db.store.createTask({
    requesterId,
    prompt: `do ${title}`,
    title,
    options: { workflow: "conversation" },
    state: initialState(),
  });
}

/** Claims the next queued chat, which must be the one named. */
export async function claim(store: PgStore, task: Pick<Task, "id">) {
  const worker = "conversation:" + randomUUID();
  expect((await store.claimConversation(worker, 60_000, 100))?.id).toBe(task.id);
  return worker;
}

/** Answers every message a claimed chat has, which ends its turn. */
export async function finish(
  store: PgStore,
  task: Pick<Task, "id">,
  worker: string,
  text = "Done",
  messages: unknown = [
    { role: "user", content: "asked" },
    { role: "assistant", content: text },
  ],
) {
  const through = (await store.listMessages(task.id, 0)).at(-1)?.seq ?? 0;
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  expect(
    await store.writeConversation(task.id, worker, {
      kind: "complete",
      through,
      text,
      usage,
      messages,
    }),
  ).toBe(true);
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await sleep(20);
  }
}

export function config(overrides: Partial<FactoryConfig> = {}): FactoryConfig {
  return {
    version: 1,
    defaults: { scmProvider: "gitlab" },
    users: [
      { email: "ada@example.com", name: "Ada", admin: false, scm: { gitlab: "ada" } },
      { email: "root@example.com", name: "Root", admin: true, scm: {} },
      { email: "eve@example.com", name: "Eve", admin: false, scm: {} },
    ],
    tlas: [
      {
        key: "PAY",
        name: "Payments",
        description: "",
        submission: "members",
        members: ["ada@example.com", "nobody@example.com"],
        repos: [
          {
            name: "ledger",
            slug: "acme/ledger",
            description: "",
            aliases: ["l"],
            readOnly: false,
            setup: ["pnpm i"],
          },
          { name: "api", slug: "acme/api", description: "", aliases: [], readOnly: true },
        ],
      },
      {
        key: "OPN",
        name: "Open",
        description: "",
        submission: "any-user",
        members: [],
        repos: [{ name: "site", slug: "acme/site", description: "", aliases: [], readOnly: false }],
      },
    ],
    ...overrides,
  };
}
