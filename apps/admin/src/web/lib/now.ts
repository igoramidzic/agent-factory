import { useCallback, useSyncExternalStore } from "react";

/** The time, which moves on every so many milliseconds. */
export function useNow(every = 1000): number {
  const subscribe = useCallback(
    (tick: () => void) => {
      const timer = setInterval(tick, every);
      return () => clearInterval(timer);
    },
    [every],
  );
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / every) * every);
}
