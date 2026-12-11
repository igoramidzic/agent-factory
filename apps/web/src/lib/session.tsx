import { createClient, type AgentFactoryClient } from "@af/client/browser";
import type { MeResponse } from "@af/core/api-contract";
import { createContext, useContext } from "react";

/** The API is on this page's own origin: the dev server passes /v1 on to it. */
export const API_BASE_URL = "";

const TOKEN_KEY = "agent-factory.token";

/** A token is only needed when the API runs with token auth; locally there is none. */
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
    // Storage is off (private mode): the token lasts until the tab closes.
  }
}

export interface Session {
  user: MeResponse["user"];
  client: AgentFactoryClient;
  /** Forgets the stored token. Absent when the API asked for none. */
  signOut?: (() => void) | undefined;
}

/** A client for the API. `onUnauthorized` runs when the API wants a (new) token. */
export function clientFor(token: string | null, onUnauthorized: () => void): AgentFactoryClient {
  const watched: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (response.status === 401) onUnauthorized();
    return response;
  };
  return createClient({
    baseUrl: API_BASE_URL,
    ...(token ? { token } : {}),
    fetch: watched,
  });
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a session above it.");
  return session;
}
