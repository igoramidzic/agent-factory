import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Area, AreaProblem } from "@af/admin-api";
import { CommandLine } from "@/components/command-line";
import { PageHeader, Panel } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import { ApiError, isSilence } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { noticeOf } from "@/lib/areas";
import { cn } from "@/lib/utils";

/** An area that has these is gone, such as one whose schema was dropped. Any other error may pass. */
const GONE: (AreaProblem | undefined)[] = ["missing", "forbidden", "outdated"];

/**
 * What a question to the server came back with. While a list changes to another page, the last one
 * stays, a little paler. It also stays when it cannot be asked for again, with what somebody was
 * filling in on it.
 */
export function Loaded<T>({
  query,
  above,
  children,
}: {
  query: UseQueryResult<T>;
  /** Where a page of one thing belongs. It leads there when that thing is gone. */
  above?: { label: string; to: string };
  children: (data: T) => ReactNode;
}) {
  const { data, error, isPlaceholderData, refetch } = query;
  if (above && error instanceof ApiError && error.status === 404)
    return <PageHeader above={above} title="Not found" description={error.message} />;
  if (error && (data === undefined || (error instanceof ApiError && GONE.includes(error.problem))))
    return <LoadError error={error} retry={refetch} />;
  if (data === undefined)
    return (
      <p
        role="status"
        className="animate-reveal py-8 text-center text-muted-foreground [animation-delay:400ms]"
      >
        Loading…
      </p>
    );
  return (
    <div
      aria-busy={isPlaceholderData}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-6 transition-opacity print:block",
        isPlaceholderData && "opacity-60",
      )}
    >
      {/* The shell says it when the app does not answer. */}
      {error && !isSilence(error) && <LoadError error={error} retry={refetch} />}
      {children(data)}
    </div>
  );
}

export function LoadError({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  if (error instanceof ApiError && error.area && error.problem)
    return (
      <AreaNotice area={error.area} problem={error.problem} said={error.message} retry={retry} />
    );
  return (
    <div className="grid justify-items-start gap-3">
      <Refusal error={error} />
      <Button variant="outline" type="button" onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}

/** Says why nothing can be shown of an area, and what to do about it. */
export function AreaNotice({
  area,
  problem,
  said,
  retry,
}: {
  area: Area;
  problem: AreaProblem;
  said: string;
  retry?: () => Promise<unknown>;
}) {
  const { schemas, deployed } = useApp();
  const { title, text, command } = noticeOf(area, problem, { schema: schemas[area], deployed });
  return (
    <Panel className="grid justify-items-start gap-3 p-4 md:p-6">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="max-w-2xl leading-relaxed text-muted-foreground">{text}</p>
      </div>
      {command && <CommandLine label="Copy the command">{command}</CommandLine>}
      {problem !== "missing" && (
        <p className="text-muted-foreground [overflow-wrap:anywhere]">
          The database said: <span className="font-mono text-[0.8125rem]">{said}</span>
        </p>
      )}
      {retry && (
        <Button variant="outline" type="button" onClick={() => void retry()}>
          Try again
        </Button>
      )}
    </Panel>
  );
}
