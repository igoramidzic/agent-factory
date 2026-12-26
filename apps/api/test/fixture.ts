import { createClient } from "@af/client/browser";
import type { PgStore } from "@af/db";
import { generateToken, hashToken } from "../src/auth";

/** Signs in someone the catalog knows, and returns a client that calls the service as them. */
export async function signIn(store: PgStore, baseUrl: string, email: string) {
  const user = await store.findUserByEmail(email);
  if (!user) throw new Error("The catalog has no " + email);
  const token = generateToken();
  await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "test" });
  return createClient({ baseUrl, token });
}
