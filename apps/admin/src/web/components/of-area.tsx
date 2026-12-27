import type { ReactNode } from "react";
import type { Area } from "../../server/database";
import { AreaNotice } from "@/components/loaded";
import { useOverview } from "@/lib/overview";

/**
 * What a page shows of its area. If there is nothing to show of all of it, the page says so once,
 * and not in each of its lists.
 */
export function OfArea({ area, children }: { area: Area; children: ReactNode }) {
  const { query } = useOverview();
  const look = query.data?.[area];
  // A slow answer to one question says nothing about the others.
  if (look?.problem && look.problem !== "slow")
    return <AreaNotice area={area} problem={look.problem} said={look.said} retry={query.refetch} />;
  return children;
}
