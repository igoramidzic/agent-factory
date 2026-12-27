import { BoxIcon, InfoIcon } from "lucide-react";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EFFORT_LABELS, modelNames, type Effort } from "@/lib/models";

export function ModelChange({
  from,
  to,
  pending = false,
}: {
  from: string;
  to: string;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const names = modelNames([from, to]);
  const distinct = names.get(from) !== names.get(to);
  const before = distinct ? names.get(from) : from;
  const after = distinct ? names.get(to) : to;
  return (
    <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground sm:gap-4 sm:text-sm">
      <span className="h-px flex-1 bg-border" />
      <div className="flex min-w-0 items-center gap-2">
        <BoxIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="text-center wrap-anywhere">
          {pending
            ? `Switching from ${before} to ${after} with your next message.`
            : `Model changed from ${before} to ${after}.`}
        </span>
        <Tooltip open={open} onOpenChange={setOpen}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="About switching models"
              className="-mx-1.5 grid size-7 shrink-0 place-items-center hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={(event) => {
                event.preventDefault();
                setOpen(true);
              }}
            >
              <InfoIcon className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            sideOffset={4}
            collisionPadding={12}
            className="max-w-[min(18rem,calc(100vw-1.5rem))] text-center text-pretty shadow-lg"
          >
            Switching models can affect response quality. Earlier messages may be summarized to fit
            the new model’s context window.
          </TooltipContent>
        </Tooltip>
      </div>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Only how long the model thinks, so this says less than a new model does. */
export function EffortChange({ from, to }: { from: Effort; to: Effort }) {
  return (
    <p className="pt-3 pb-1 text-center text-xs text-muted-foreground [div+&]:pt-0">
      Thinking changed from {EFFORT_LABELS[from]} to {EFFORT_LABELS[to]}
    </p>
  );
}

/** The code the chat reads from here on is another branch's. */
export function BranchChange({
  repository,
  from,
  to,
}: {
  repository: string;
  from: string | null;
  to: string;
}) {
  return (
    <p className="py-2 text-center text-xs wrap-anywhere text-muted-foreground">
      Branch of {repository} changed {from && `from ${from} `}to {to}
    </p>
  );
}
