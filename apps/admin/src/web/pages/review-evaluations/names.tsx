/** Models and instructions that take part, as they are called everywhere. */

import { Link } from "react-router";
import type { Contender } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { LINK, ROW_LINK } from "@/components/code";
import { to } from "@/lib/links";
import { useVersionNames } from "@/lib/review-evaluations/versions";
import { cn } from "@/lib/utils";

/** A model that takes part, with how much it thinks. */
export function ContenderName({
  contender: { model, effort },
  inUse,
  among = [],
}: {
  contender: Contender;
  /** The one that reviews real requests. */
  inUse?: Contender | null;
  /** The others beside it. */
  among?: Contender[];
}) {
  const used = inUse?.model === model && (inUse.effort === effort || !effort);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <Model model={model} among={among.map(({ model }) => model)} />
      {(effort || used) && (
        <span className="whitespace-nowrap text-muted-foreground">
          {[effort, used && "in use"].filter(Boolean).join(", ")}
        </span>
      )}
    </span>
  );
}

/** What a model was told, by the day on which that was new. */
export function InstructionsLink({
  version,
  row,
  exact,
}: {
  version: string;
  row?: boolean;
  /** Shows its ID as well. */
  exact?: boolean;
}) {
  const nameOf = useVersionNames();
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <Link
        to={to.instructionsVersion(version)}
        title={version}
        data-row={row || undefined}
        className={cn("whitespace-nowrap", row ? cn("font-medium", ROW_LINK) : LINK)}
      >
        {nameOf ? nameOf(version) : "…"}
      </Link>
      {exact && <VersionId>{version}</VersionId>}
    </span>
  );
}

/** Changes with anything that a model is told and given. */
export const VersionId = ({ children }: { children: string }) => (
  <span className="font-mono text-[0.8125rem] text-muted-foreground">{children}</span>
);
