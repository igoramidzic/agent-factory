import {
  createAccountClient,
  createClient,
  type AccountClient,
  type AgentFactoryClient,
} from "@af/client/browser";
import { API_PREFIX, type MeResponse } from "@af/core/api-contract";
import { TOKEN_KEY } from "@af/core/browser-session";
import { createContext, useContext } from "react";
import { trackedClient } from "@/lib/analytics";
import { store, stored } from "@/lib/storage";

/**
 * The API is on this page's own origin: it serves this page (in development the
 * dev server passes /v1 on). Under a path of that origin when the page's <base> names one, which is how
 * the app is served behind a load balancer that gives it a path prefix.
 */
export const API_BASE_URL =
  typeof document === "undefined" ? "" : new URL(document.baseURI).pathname.replace(/\/+$/, "");

export const readToken = () => stored(TOKEN_KEY);

/** Without storage, the sign-in lasts until the tab closes. */
export const writeToken = (token: string | null) => store(TOKEN_KEY, token);

export interface Session {
  user: MeResponse["user"];
  analyst?: { connected: boolean; connect: (signal: AbortSignal) => Promise<void> } | undefined;
  gitlabAvailable?: boolean | undefined;
  jiraDemo?: boolean | undefined;
  reviewsAvailable?: boolean | undefined;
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
    // A base path beginning with // would turn a relative API route into a host.
    const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
    if (url.origin !== window.location.origin) throw new Error("Unexpected API origin.");
    if (!url.pathname.startsWith(`${API_BASE_URL}${API_PREFIX}/`) || url.pathname.startsWith("//"))
      throw new Error("Unexpected API path.");
    const response = await fetch(url.pathname + url.search, {
      ...init,
      mode: "same-origin",
      redirect: "error",
    });
    if (response.status === 401) onUnauthorized();
    return response;
  };
  const options = { baseUrl: API_BASE_URL, ...(token ? { token } : {}), fetch: watched };
  return { client: trackedClient(createClient(options)), account: createAccountClient(options) };
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a signed-in session above it.");
  return session;
}
