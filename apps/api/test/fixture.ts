import { createClient } from "@af/client/browser";
import { factoryConfigSchema } from "@af/core";
import { createGitFixture } from "@af/core/testing";
import { syncCatalog, type PgStore } from "@af/db";
import { createTestDatabase } from "@af/db/testing";
import type pg from "pg";
import { onTestFinished, vi } from "vitest";
import type { z } from "zod";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import type { AppOptions } from "../src/service";

/** A database of its own, for as long as the test runs. */
export async function testDatabase() {
  const db = await createTestDatabase();
  onTestFinished(() => db.cleanup());
  return db;
}

/** A git repository with one commit of these files, for as long as the test runs. */
export async function testRepository(files: Parameters<typeof createGitFixture>[0]) {
  const repository = await createGitFixture(files);
  onTestFinished(() => repository.cleanup());
  return repository;
}

/** Loads a catalog, which may leave out what `factory.yaml` may leave out. */
export function loadCatalog(pool: pg.Pool, catalog: z.input<typeof factoryConfigSchema>) {
  const config = factoryConfigSchema.parse(catalog);
  return syncCatalog(pool, config, config.defaults);
}

/** Runs the service for as long as the test runs, for people with a token. Returns its address. */
export async function serve(store: PgStore, options: Omit<AppOptions, "store" | "auth"> = {}) {
  const app = await buildApp({ store, auth: createTokenAuth(store), ...options });
  onTestFinished(() => app.close());
  return app.listen({ host: "127.0.0.1", port: 0 });
}

/** An API token of someone the service knows, for calls that go without the client. */
export async function tokenFor(store: PgStore, email: string) {
  const user = await store.findUserByEmail(email);
  if (!user) throw new Error("The service does not know " + email);
  const token = generateToken();
  await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "test" });
  return token;
}

/** Signs in someone the service knows, and returns a client that calls it as them. */
export const signIn = async (store: PgStore, baseUrl: string, email: string) =>
  createClient({ baseUrl, token: await tokenFor(store, email) });

/** Signs in someone new, whom no catalog names. `Ada` is ada@example.com. */
export async function newPerson(store: PgStore, baseUrl: string, name: string, isAdmin = false) {
  const email = name.toLowerCase() + "@example.com";
  await store.upsertUser({ email, displayName: name, isAdmin, scmLogins: {} });
  return signIn(store, baseUrl, email);
}

/** Jira as the service offers it to chats. What a connected one answers is always this issue. */
export function jiraFor(connected: boolean) {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (...[url, init]: Parameters<typeof fetch>) =>
    typeof url === "string" && url.startsWith("https://api.atlassian.com/")
      ? Response.json({ key: "CODY-120", fields: { summary: "Broken export" } })
      : real(url, init),
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const access = vi.fn(async () => ({
    site: "https://demo.atlassian.net",
    cloudId: "cloud",
    accessToken: "grant",
    connectionId: "connection",
  }));
  const status = async () => ({ id: "jira" as const, configured: true, connected });
  return { access, status };
}
