import { createClient } from "@af/client/browser";
import type { PgStore } from "@af/db";
import { onTestFinished, vi } from "vitest";
import { generateToken, hashToken } from "../src/auth";

/** Signs in someone the catalog knows, and returns a client that calls the service as them. */
export async function signIn(store: PgStore, baseUrl: string, email: string) {
  const user = await store.findUserByEmail(email);
  if (!user) throw new Error("The catalog has no " + email);
  const token = generateToken();
  await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "test" });
  return createClient({ baseUrl, token });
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
