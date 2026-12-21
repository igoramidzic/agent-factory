import type { AccountClient } from "@af/client/browser";
import type { MeResponse } from "@af/core/api-contract";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { requestSilentAnalystCodeAtRoot } from "@/lib/redirect-sign-in";

/** Only shared-root deployments can reuse the existing Okta session.
 * Keep chat interactive throughout and never open a popup without a click. */
export function useAnalystSignIn(
  token: string | null,
  analyst: MeResponse["analyst"],
  account: AccountClient,
) {
  const cache = useQueryClient();
  const [failedRoot, setFailedRoot] = useState<string>();
  const root = analyst?.rootRedirectUri;
  const attempt = token && !analyst?.connected && root !== failedRoot ? root : undefined;
  const markConnected = useCallback(() => {
    cache.setQueryData<MeResponse>(["me", token], (old) =>
      old?.analyst ? { ...old, analyst: { ...old.analyst, connected: true } } : old,
    );
  }, [cache, token]);

  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Bound the exchange as well as the iframe. A stalled API must never
    // leave the manual connection action hidden indefinitely.
    const timeout = setTimeout(() => {
      controller.abort();
      setFailedRoot(attempt);
    }, 15_000);
    async function signIn(uri: string) {
      try {
        const input = await requestSilentAnalystCodeAtRoot(
          uri,
          () => account.analystConfig(signal),
          signal,
        );
        signal.throwIfAborted();
        await account.connectAnalyst(input, signal);
        if (!signal.aborted) markConnected();
      } catch {
        if (!signal.aborted) setFailedRoot(uri);
      } finally {
        clearTimeout(timeout);
      }
    }
    // A StrictMode mount can be torn down immediately and replayed.
    queueMicrotask(() => {
      if (!signal.aborted) void signIn(attempt);
    });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [account, attempt, markConnected]);

  return { showConnect: !root || (!analyst.connected && failedRoot === root), markConnected };
}
