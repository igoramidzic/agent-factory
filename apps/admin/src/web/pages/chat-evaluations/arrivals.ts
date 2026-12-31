import { useState } from "react";

/** What comes later than this many others at once does not wait any longer. */
const LAST = 6;

/**
 * Tells which things came in since the page was opened. Each gets its place among those that came at
 * the same time, from 0, and keeps it, so that it comes in only once. Null: it was there already.
 */
export function useArrivals(ids: string[]): (id: string) => number | null {
  const [orders, setOrders] = useState<Map<string, number | null>>(
    () => new Map(ids.map((id) => [id, null])),
  );
  const isNew = ids.some((id) => !orders.has(id));
  if (isNew || new Set(ids).size !== orders.size) {
    let arrived = 0;
    setOrders(
      new Map(ids.map((id) => [id, orders.has(id) ? orders.get(id)! : Math.min(arrived++, LAST)])),
    );
  }
  return (id) => orders.get(id) ?? null;
}
