/** Whether the latest changes were evaluated, for both evaluators. */

import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { LatestChats, LatestReviews } from "@af/admin-api";
import { Panel } from "@/components/page";
import { Prose } from "@/components/prose";
import { TONES } from "@/components/state";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useApi, type Json } from "@/lib/api";
import { chatStatusOf, reviewStatusOf, type Status } from "@/lib/evaluations/latest";
import { count } from "@/lib/format";
import { cn } from "@/lib/utils";

/** An evaluation takes minutes, and a change to the app is seen as soon as somebody looks. */
const every = (last: { state: string } | undefined) =>
  last?.state === "running" ? 15_000 : 60_000;

/** Null until it is known, and where there is no evaluator or it cannot be read. */
export function useReviewStatus(): Status | null {
  const { data, error } = useApi<LatestReviews>("/evaluations/latest", {}, { every });
  return data && !error ? reviewStatusOf(data satisfies Json<LatestReviews>) : null;
}
export function useChatStatus({ enabled = true } = {}): Status | null {
  const { data, error } = useApi<LatestChats>("/chat-evaluations/latest", {}, { every, enabled });
  return data && !error ? chatStatusOf(data) : null;
}

/** One or both of them. Nothing, as long as there is nothing to say. */
export function LatestPanel({ all }: { all: (Status | null)[] }) {
  const there = all.filter((one) => one !== null);
  if (!there.length) return null;
  return (
    <Panel>
      <ul className="divide-y">
        {there.map((status) => (
          <One key={status.title} status={status} />
        ))}
      </ul>
    </Panel>
  );
}

/** More changes than these say no more than their number. */
const MOST = 12;

function One({ status: { word, title, text, changes, action } }: { status: Status }) {
  const [open, setOpen] = useState(false);
  const Icon = word.icon;
  const more = changes.length - MOST;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span title={word.label}>
        <Icon
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-4 shrink-0",
            TONES[word.tone],
            word.tone === "busy" && "animate-breathe motion-reduce:animate-none",
          )}
        />
        <span className="sr-only">{word.label}: </span>
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="grid min-w-0 flex-1 basis-80 gap-0.5">
          <h3 className="font-medium [overflow-wrap:anywhere]">{title}</h3>
          <p className="max-w-3xl [overflow-wrap:anywhere] text-muted-foreground">{text}</p>
          {changes.length > 0 && (
            <Collapsible open={open} onOpenChange={setOpen}>
              <CollapsibleTrigger className="mt-1 items-center gap-1 text-muted-foreground hover:text-foreground">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-3.5 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
                />
                What changed
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="grid list-disc gap-1 pt-1.5 pl-5">
                  {changes.slice(0, MOST).map((change) => (
                    <li key={change} className="[overflow-wrap:anywhere]">
                      <Prose>{change}</Prose>
                    </li>
                  ))}
                  {more > 0 && (
                    <li className="text-muted-foreground">and {count(more, "more change")}</li>
                  )}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
        {action && (
          <Button variant="outline" asChild>
            <Link to={action.to}>{action.label}</Link>
          </Button>
        )}
      </div>
    </li>
  );
}
