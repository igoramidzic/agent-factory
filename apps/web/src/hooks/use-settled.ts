import { useEffect, useState } from "react";

/** The value once it has stopped changing for a moment, so that not every letter typed is asked for. */
export function useSettled<T>(value: T, ms = 200): T {
  const [settled, settle] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => settle(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
