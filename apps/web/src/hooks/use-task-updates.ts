import { useQueryClient } from "@tanstack/react-query";
import { createContext, useEffect, useState } from "react";
import { toast } from "sonner";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

export const TasksReady = createContext(true);

/** Subscribe before the initial reads so a change cannot slip between the
 * snapshot and subscription. Slow proxies must not block the first render. */
export function useTaskUpdates() {
  const { client } = useSession();
  const cache = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let started = false;
    const start = () => {
      started = true;
      setReady(true);
    };
    const timeout = setTimeout(start, 2500);
    void (async () => {
      try {
        for await (const update of client.streamTaskUpdates(abort.signal)) {
          if (abort.signal.aborted) return;
          if (update.kind === "sync") {
            clearTimeout(timeout);
            if (started) {
              await cache.cancelQueries({ queryKey: ["tasks"] });
              if (!abort.signal.aborted) void cache.invalidateQueries({ queryKey: ["tasks"] });
            } else start();
          } else applyTaskChange(cache, update);
        }
      } catch {
        // The shared client reconnects transient errors and handles sign-out.
        if (!abort.signal.aborted) {
          start();
          toast.error("Live task updates are unavailable. Reload to see the latest tasks.");
        }
      }
    })();
    return () => {
      clearTimeout(timeout);
      abort.abort();
    };
  }, [client, cache]);
  return ready;
}
