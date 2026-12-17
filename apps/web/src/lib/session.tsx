import {
  createAccountClient,
  createClient,
  type AccountClient,
  type AgentFactoryClient,
} from "@af/client/browser";
import type { MeResponse } from "@af/core/api-contract";
import { createContext, useContext } from "react";

/**
 * The API is on this page's own origin: it serves this page (in development the
 * dev server passes /v1 on). Under a path of that origin when the page's <base> names one, which is how
 * the app is served behind a load balancer that gives it a path prefix.
 */
export const API_BASE_URL = new URL(document.baseURI).pathname.replace(/\/+$/, "");

const TOKEN_KEY = "agent-factory.token";

export function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function writeToken(token: string | null): void {
  try {
    if (token === null) window.localStorage.removeItem(TOKEN_KEY);
    else window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage is off (private mode): the sign-in lasts until the tab closes.
  }
}

export interface Session {
  user: MeResponse["user"];
  /** Other people's tasks can be looked at here. */
  seesAllTasks: boolean;
  jiraDemo?: boolean | undefined;
  suggestionsAvailable?: boolean | undefined;
  client: AgentFactoryClient;
  account: AccountClient;
  /**
   * Revokes the token and returns to the sign-in page. Null where there is nothing
   * to sign out of: an API with local auth, which asks for no token.
   */
  signOut: (() => void) | null;
}

export interface Clients {
  client: AgentFactoryClient;
  account: AccountClient;
}

/**
 * Clients for a token, or for none (an API with local auth asks for none).
 * `onUnauthorized` runs when the API does not accept what it was given.
 */
export function clientsFor(token: string | null, onUnauthorized: () => void): Clients {
  const watched: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (response.status === 401) onUnauthorized();
    return response;
  };
  const options = { baseUrl: API_BASE_URL, ...(token ? { token } : {}), fetch: watched };
  return { client: createClient(options), account: createAccountClient(options) };
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a signed-in session above it.");
  return session;
}
