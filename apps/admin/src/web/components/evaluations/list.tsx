/** What the lists of evaluations have in common. */

import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { Panel } from "@/components/page";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";

/** When, and by whom. */
export const Started = ({
  evaluation: { createdAt, startedBy },
}: {
  evaluation: { createdAt: string; startedBy: string | null };
}) => (
  <>
    <Ago at={createdAt} />
    {startedBy && ` by ${startedBy}`}
  </>
);

/** What a model is tried as, beside the name of its evaluation. */
export const KindMark = ({
  kind: { label, icon: Icon },
}: {
  kind: { label: string; icon: LucideIcon };
}) => (
  <span className="inline-flex shrink-0 items-center gap-1 text-[0.75rem] font-normal whitespace-nowrap text-muted-foreground">
    <Icon aria-hidden="true" className="size-3.5 shrink-0" />
    {label}
  </span>
);

/** What an evaluation is, while there is none. */
export const First = ({ begin, children }: { begin: string; children: string }) => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is no evaluation yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">{children}</p>
    </div>
    <Button asChild>
      <Link to={begin}>Start the first one</Link>
    </Button>
  </Panel>
);
