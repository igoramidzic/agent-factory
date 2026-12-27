import type { Overview } from "../../server/overview";
import { useApi } from "@/lib/api";
import { attention } from "@/lib/attention";
import { useNow } from "@/lib/now";

/** The state of all three parts. The navigation asks for it too, so one answer does for both. */
export function useOverview() {
  const query = useApi<Overview>("/overview", {}, { every: 10_000 });
  const now = useNow(10_000);
  return { query, items: query.data ? attention(query.data, now) : [] };
}
