import {
  createAccountClient,
  createClient,
  type AccountClient,
  type AgentFactoryClient,
} from "@af/client/browser";
import type { MeResponse } from "@af/core/api-contract";
import { createContext, useContext } from "react";

/** The API is on this page's own origin: the Worker (or the dev server) passes /v1 on. */
export const API_BASE_URL = "";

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
  client: AgentFactoryClient;
  account: AccountClient;
  /** Revokes the token and returns to the sign-in page. */
  signOut: () => void;
}

export interface Clients {
  client: AgentFactoryClient;
  account: AccountClient;
}

/** Clients for a token. `onUnauthorized` runs when the API stops accepting it. */
export function clientsFor(token: string, onUnauthorized: () => void): Clients {
  const watched: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (response.status === 401) onUnauthorized();
    return response;
  };
  return {
    client: createClient({ baseUrl: API_BASE_URL, token, fetch: watched }),
    account: createAccountClient({ baseUrl: API_BASE_URL, token, fetch: watched }),
  };
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a signed-in session above it.");
  return session;
}
