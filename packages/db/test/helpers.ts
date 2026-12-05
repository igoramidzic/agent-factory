import type { FactoryConfig } from "@af/core";
import type { TestDatabase } from "../src/testing";

export async function seedUser(db: TestDatabase, email: string, isAdmin = false) {
  return db.store.upsertUser({ email, displayName: email.split("@")[0]!, isAdmin, scmLogins: {} });
}

export async function seedTask(db: TestDatabase, requesterId: string, title = "task") {
  return db.store.createTask({ requesterId, prompt: `do ${title}`, title, options: {} });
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
    defaults: { scmProvider: "github" },
    users: [
      { email: "ada@example.com", name: "Ada", admin: false, scm: { github: "ada" } },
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
