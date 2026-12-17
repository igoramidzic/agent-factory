import type { RunnerDto, SandboxDto } from "@af/core/api-contract";
import { BoxIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isUp, useRunners, useTaskRunners } from "@/hooks/use-runners";
import { useSandboxes } from "@/hooks/use-sandboxes";
import { formatClock, formatDay, formatDuration, formatMemory } from "@/lib/format";
import { cn } from "@/lib/utils";

const STATE: Record<RunnerDto["state"], string> = {
  starting: "Starting",
  running: "Running",
  ended: "Ended",
  lost: "Stopped responding",
  missing: "Never started",
};

const usage = (cpu: number | null, memMb: number | null) =>
  [cpu === null ? null : `CPU ${Math.round(cpu)}%`, memMb === null ? null : formatMemory(memMb)]
    .filter(Boolean)
    .join(" · ");

/**
 * The containers that worked on a task, a click away. Nothing until there is one.
 * A container may serve several turns. Each links to its own details.
 */
export function TaskContainers({
  taskId,
  working,
  now,
}: {
  taskId: string;
  working: boolean;
  now: number;
}) {
  const dispatch = useRunners(true, false).data !== undefined;
  const runners = useTaskRunners(taskId, dispatch, working).data ?? [];
  const sandbox = useSandboxes(working).data?.sandboxes.find((entry) => entry.task?.id === taskId);

  if (runners.length > 0) {
    return (
      <ContainersPopover count={runners.length}>
        {runners.map((runner, index) => (
          <li key={runner.id}>
            <RunnerRow
              runner={runner}
              turn={runners.length - index}
              turns={runners.length}
              now={now}
            />
          </li>
        ))}
      </ContainersPopover>
    );
  }
  if (working && sandbox)
    return (
      <ContainersPopover count={1}>
        <li>
          <SandboxRow sandbox={sandbox} now={now} />
        </li>
      </ContainersPopover>
    );
  return null;
}

function ContainersPopover({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger className="group flex h-7 cursor-pointer items-center gap-1.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-expanded:text-foreground">
        <BoxIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {count === 1 ? "1 container" : `${count} containers`}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 group-aria-expanded:rotate-180 motion-safe:transition-transform"
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Containers"
        className="max-h-(--radix-popover-content-available-height) overflow-y-auto p-1"
      >
        <ul className="grid">{children}</ul>
      </PopoverContent>
    </Popover>
  );
}

function Dot({ state }: { state: RunnerDto["state"] | "other" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0",
        state === "running" && "animate-pulse bg-positive",
        state === "starting" && "animate-pulse bg-muted-foreground",
        (state === "ended" || state === "other") && "bg-muted-foreground/50",
        (state === "lost" || state === "missing") && "bg-negative",
      )}
    />
  );
}

function RunnerRow({
  runner,
  turn,
  turns,
  now,
}: {
  runner: RunnerDto;
  turn: number;
  turns: number;
  now: number;
}) {
  const up = isUp(runner);
  const start = new Date(runner.startedAt).getTime();
  const lastSeen = runner.endedAt ?? runner.seenAt;
  const end = up ? now : lastSeen ? new Date(lastSeen).getTime() : start;
  const day = formatDay(runner.startedAt, now);
  const when = `${day === "Today" ? "" : `${day}, `}${formatClock(runner.startedAt).slice(0, 5)}`;
  const figures = up
    ? usage(runner.cpuPercent, runner.memUsedMb) || "waiting for its first report"
    : usage(runner.cpuPeakPercent, runner.memPeakMb)
      ? `peak ${usage(runner.cpuPeakPercent, runner.memPeakMb)}`
      : null;
  return (
    <Link
      to={`/containers/${encodeURIComponent(runner.id)}`}
      className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-1.5 text-xs transition-colors hover:bg-muted/60"
      title={runner.id}
    >
      <span className="flex min-w-0 items-center gap-2">
        <Dot state={runner.state} />
        <span
          className={cn(
            "truncate font-medium",
            (runner.state === "lost" || runner.state === "missing") && "text-negative",
          )}
        >
          {STATE[runner.state]}
        </span>
        <span className="ml-auto shrink-0 font-mono text-muted-foreground tabular-nums">
          {formatDuration(end - start)}
        </span>
      </span>
      <ChevronRightIcon className="row-span-2 size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      <span className="truncate pl-3.5 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
        {turns > 1 && `#${turn} · `}
        {when}
        {figures && ` · ${figures}`}
      </span>
    </Link>
  );
}

function SandboxRow({ sandbox, now }: { sandbox: SandboxDto; now: number }) {
  const running = sandbox.status === "running";
  const figures = usage(sandbox.cpuPercent, sandbox.memUsedMb);
  return (
    <Link
      to={`/containers/local/${encodeURIComponent(sandbox.id)}`}
      title={sandbox.id}
      className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-1.5 text-xs transition-colors hover:bg-muted/60"
    >
      <span className="flex items-center gap-2">
        <Dot state={running ? "running" : "other"} />
        <span className="shrink-0 font-medium capitalize">{sandbox.status}</span>
        {running && sandbox.createdAt && (
          <span className="ml-auto font-mono text-muted-foreground tabular-nums">
            {formatDuration(now - Date.parse(sandbox.createdAt))}
          </span>
        )}
      </span>
      <ChevronRightIcon className="row-span-2 size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      {running && figures && (
        <span className="pl-3.5 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
          {figures}
        </span>
      )}
    </Link>
  );
}
