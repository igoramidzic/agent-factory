import { ApiError } from "@af/client/browser";
import { TOKEN_KEY } from "@af/core/browser-session";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

// Deliberately component-local. No query cache, browser persistence or reuse on return.
export function useLiveReview<T>(
  load: (prior: T | undefined, more: boolean) => Promise<T>,
  busy?: (data: T) => boolean,
) {
  const { user } = useSession();
  const channel = useRef<BroadcastChannel | null>(null);
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const last = useRef<T>(undefined);
  const generation = useRef(0);
  const timer = useRef<number>(undefined);
  const retry = useRef(0);
  const backoff = useRef(0);
  const clear = useCallback(() => {
    generation.current++;
    window.clearTimeout(timer.current);
    last.current = undefined;
    setData(undefined);
  }, []);
  const refresh = useCallback(
    function reload(more = false) {
      if (document.hidden) return;
      window.clearTimeout(timer.current);
      if (retry.current > Date.now()) {
        timer.current = window.setTimeout(reload, retry.current - Date.now());
        return;
      }
      const turn = ++generation.current;
      setLoading(true);
      setError("");
      void load(last.current, more)
        .then((value) => {
          if (generation.current !== turn) return;
          last.current = value;
          setData(value);
          backoff.current = 0;
          setLoading(false);
          timer.current = window.setTimeout(reload, busy?.(value) ? 3000 : 90000);
        })
        .catch((reason: unknown) => {
          if (generation.current !== turn) return;
          clear();
          setLoading(false);
          setError(errorMessage(reason));
          const status = reason instanceof ApiError ? reason.status : 0;
          if (status === 403 || status === 404) {
            channel.current?.postMessage("invalidate");
            return;
          }
          backoff.current = Math.min(
            600000,
            Math.max(status === 429 ? 90000 : 10000, backoff.current * 2),
          );
          if (status === 429) retry.current = Date.now() + backoff.current;
          timer.current = window.setTimeout(reload, backoff.current);
        });
    },
    [load, busy, clear],
  );
  useEffect(() => {
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("reviews:" + API_BASE_URL + ":" + user.id);
      channel.current.onmessage = () => {
        clear();
        setLoading(false);
        setError("GitLab access changed. Refresh to check access.");
      };
    }
    const focus = () => {
      if (document.hidden) clear();
      else refresh();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === TOKEN_KEY || !event.key) {
        clear();
        window.location.reload();
      }
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) focus();
    };
    window.addEventListener("pageshow", restore);
    focus();
    window.addEventListener("focus", focus);
    window.addEventListener("online", focus);
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("pagehide", clear);
    return () => {
      channel.current?.close();
      channel.current = null;
      window.removeEventListener("pageshow", restore);
      generation.current++;
      window.clearTimeout(timer.current);
      window.removeEventListener("focus", focus);
      window.removeEventListener("online", focus);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("pagehide", clear);
    };
  }, [refresh, clear, user.id]);
  return { data, loading, error, refresh, clear };
}
