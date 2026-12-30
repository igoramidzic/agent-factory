import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { JobView } from "../../server/job";
import { get, LIVE_MS, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";

export const JOB = ["/index/job"];
/** While a run goes on. */
export const FOLLOW_MS = 1500;

/** A run that was asked to stop has still something to put away. */
export const goesOn = (job: Json<JobView> | undefined) =>
  job?.state === "running" || job?.state === "stopping";

/**
 * The run that this app started, with all that it wrote. Asks only for the lines that are new. A
 * deployment starts none.
 */
export function useJob() {
  const client = useQueryClient();
  const { deployed } = useApp();
  return useQuery({
    enabled: !deployed,
    queryKey: JOB,
    queryFn: async ({ signal }) => {
      const before = client.getQueryData<Json<JobView>>(JOB);
      const known = before?.lines ?? [];
      const view = await get<JobView>("/index/job", { after: known.at(-1)?.number }, signal);
      // Another run counts its lines from the start.
      if (known.length && view.startedAt !== before?.startedAt)
        return get<JobView>("/index/job", {}, signal);
      return { ...view, lines: [...known, ...view.lines] };
    },
    refetchInterval: ({ state: { data } }) => (goesOn(data) ? FOLLOW_MS : LIVE_MS),
  });
}
