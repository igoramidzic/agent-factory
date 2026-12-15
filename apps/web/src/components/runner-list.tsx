import type { RunnerDto, RunnersResponse } from "@af/core/api-contract";
import { ContainerIcon, OctagonXIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isUp } from "@/hooks/use-runners";
import { useStopRunner } from "@/hooks/use-stop-runner";
import { errorMessage, formatAge, formatClock, formatDuration, formatMemory } from "@/lib/format";
import { STEP_LABEL } from "@/lib/steps";
import { cn } from "@/lib/utils";

/** How much of something is in use, as a bar with the figure over it. */
function Meter({ label, text, percent }: { label: string; text: string; percent: number | null }) {
  const high = percent !== null && percent >= 90;
  return (
    <div className="grid min-w-24 gap-1">
      <span
        className={cn("font-mono text-xs whitespace-nowrap tabular-nums", high && "text-negative")}
      >
        {text}
      </span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? 0}
        aria-valuetext={text}
        className="h-1 bg-muted"
      >
        <div
          className={cn("h-full", high ? "bg-negative" : "bg-foreground")}
          style={{ width: `${Math.min(100, percent ?? 0)}%` }}
        />
      </div>
    </div>
  );
}

type Usage = Pick<RunnerDto, "cpus" | "cpuPercent" | "memUsedMb" | "memLimitMb">;

function CpuMeter({ usage }: { usage: Usage }) {
  const of = usage.cpus === null ? "" : ` of ${usage.cpus} CPU${usage.cpus === 1 ? "" : "s"}`;
  // The first figure takes two looks.
  const share = usage.cpuPercent === null ? "–" : `${Math.round(usage.cpuPercent)}%`;
  return <Meter label="CPU" text={`${share}${of}`} percent={usage.cpuPercent} />;
}

function MemoryMeter({ usage }: { usage: Usage }) {
  const { memUsedMb, memLimitMb } = usage;
  const percent = memUsedMb !== null && memLimitMb ? (100 * memUsedMb) / memLimitMb : null;
  const text =
    memUsedMb === null
      ? "–"
      : `${formatMemory(memUsedMb)}${memLimitMb ? ` / ${formatMemory(memLimitMb)}` : ""}`;
  return <Meter label="Memory" text={text} percent={percent} />;
}

function Figure({ label, value, children }: { label: string; value: number; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "m-0 flex items-baseline gap-1.5 text-2xl leading-none font-semibold tracking-tight",
          value === 0 && "text-muted-foreground",
        )}
      >
        {value}
        <span className="text-xs font-normal tracking-normal text-muted-foreground">
          {children}
        </span>
      </dd>
    </div>
  );
}

/** How many there are, how many more there may be, and what the service itself takes. */
export function RunnerSummary({ data }: { data: RunnersResponse }) {
  const count = (state: RunnerDto["state"]) =>
    data.runners.filter((runner) => runner.state === state).length;
  return (
    <div className="grid gap-x-6 gap-y-5 sm:grid-cols-[3fr_2fr]">
      <dl className="m-0 grid grid-cols-3 gap-x-6">
        <Figure label="Running" value={count("running")}>
          of {data.max}
        </Figure>
        <Figure label="Starting" value={count("starting")}>
          {null}
        </Figure>
        <Figure label="Tasks waiting" value={data.queued}>
          {null}
        </Figure>
      </dl>
      <div className="grid content-start gap-1.5">
        <span className="text-xs text-muted-foreground">The service (API, web app)</span>
        <div className="flex gap-6">
          <CpuMeter usage={data.service} />
          <MemoryMeter usage={data.service} />
        </div>
      </div>
    </div>
  );
}

/**
 * The step and the command in hand. They come with the list: an event stream per row
 * would use up the few connections a browser opens to one host.
 */
function Doing({ task }: { task: NonNullable<RunnerDto["task"]> }) {
  return (
    <span className="truncate text-xs text-muted-foreground" title={task.tool ?? undefined}>
      {task.step ? (STEP_LABEL[task.step] ?? task.step) : "Starting"}
      {task.tool && <span className="font-mono"> · {task.tool}</span>}
    </span>
  );
}

function TaskLink({ task }: { task: NonNullable<RunnerDto["task"]> }) {
  return (
    <Link to={`/tasks/${task.id}`} className="truncate text-xs font-medium hover:underline">
      {task.title}
    </Link>
  );
}

const muted = (text: string) => <span className="text-xs text-muted-foreground">{text}</span>;

function Work({ runner }: { runner: RunnerDto }) {
  if (runner.othersTask) return muted("Someone else's task");
  if (!runner.task) return muted("Looking for a task");
  return (
    <div className="grid min-w-0 gap-0.5">
      <TaskLink task={runner.task} />
      {!runner.task.mine && muted(runner.task.requester?.displayName ?? "Someone else")}
      {runner.state === "starting" ? (
        muted("Waiting for the container to start")
      ) : runner.task.status === "running" ? (
        <Doing task={runner.task} />
      ) : (
        muted("Finishing")
      )}
    </div>
  );
}

/** The runners that are up: what each is doing, and what that takes. */
export function RunnerTable({ runners, now }: { runners: readonly RunnerDto[]; now: number }) {
  const stop = useStopRunner();
  const [target, setTarget] = useState<NonNullable<RunnerDto["task"]> | null>(null);
  const confirm = () => {
    if (!target) return;
    setTarget(null);
    stop.mutate(target.id, {
      onSuccess: () => toast.success("Stopping. The container goes within a few seconds."),
      onError: (error) => toast.error(`Could not stop it: ${errorMessage(error)}`),
    });
  };
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Container</TableHead>
            <TableHead>Doing</TableHead>
            <TableHead className="hidden sm:table-cell">CPU</TableHead>
            <TableHead className="hidden sm:table-cell">Memory</TableHead>
            <TableHead className="hidden text-right md:table-cell">Up</TableHead>
            <TableHead className="w-0 pr-4" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {runners.map((runner) => (
            <TableRow key={runner.id}>
              <TableCell className="max-w-40 pl-4">
                <div className="flex items-center gap-2">
                  <ContainerIcon
                    className={cn(
                      "size-3.5 shrink-0",
                      runner.state === "running" ? "text-positive" : "text-muted-foreground",
                    )}
                  />
                  <div className="grid min-w-0">
                    <Link
                      to={`/containers/${encodeURIComponent(runner.id)}`}
                      className="truncate font-mono text-xs hover:underline"
                      title={runner.id}
                    >
                      {runner.id}
                    </Link>
                    <span className="text-[0.6875rem] text-muted-foreground">{runner.state}</span>
                  </div>
                </div>
              </TableCell>
              <TableCell className="max-w-64">
                <Work runner={runner} />
                {runner.memUsedMb !== null && (
                  <span className="font-mono text-[0.6875rem] text-muted-foreground tabular-nums sm:hidden">
                    {runner.cpuPercent === null ? "" : `${Math.round(runner.cpuPercent)}% CPU · `}
                    {formatMemory(runner.memUsedMb)}
                  </span>
                )}
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                {runner.seenAt ? <CpuMeter usage={runner} /> : muted("–")}
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                {runner.seenAt ? <MemoryMeter usage={runner} /> : muted("–")}
              </TableCell>
              <TableCell className="hidden text-right font-mono text-xs tabular-nums md:table-cell">
                {formatDuration(now - new Date(runner.startedAt).getTime())}
              </TableCell>
              <TableCell className="pr-4 text-right">
                {runner.task?.mine && ["queued", "running"].includes(runner.task.status) && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={stop.isPending && stop.variables === runner.task.id}
                    onClick={() => setTarget(runner.task)}
                  >
                    <OctagonXIcon data-icon="inline-start" /> Stop
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop this container?</DialogTitle>
            <DialogDescription>
              {`"${target?.title}" is cancelled, and its container ends with it. Work it has not published is lost; send the task a message afterwards to start it again.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep it</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirm}>
              Stop
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const ENDING: Partial<Record<RunnerDto["state"], string>> = {
  lost: "Stopped responding",
  missing: "Never started",
};

/**
 * The runners that are gone: what they worked on, how long, and the most CPU and memory
 * they took. `clock`: when each started, for a list grouped by day, instead of how long ago.
 */
export function EndedRunners({
  runners,
  now,
  clock = false,
}: {
  runners: readonly RunnerDto[];
  now: number;
  clock?: boolean;
}) {
  return (
    <ul className="divide-y">
      {runners
        .filter((runner) => !isUp(runner))
        .map((runner) => {
          const end = runner.endedAt ?? runner.seenAt;
          const problem = ENDING[runner.state];
          return (
            <li
              key={runner.id}
              className="flex items-center gap-3 px-(--card-spacing) py-2.5 text-xs"
            >
              <div className="grid min-w-0 flex-1">
                {runner.task ? (
                  <TaskLink task={runner.task} />
                ) : (
                  muted(runner.othersTask ? "Someone else's task" : "Found nothing to do")
                )}
                <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">
                  {runner.task &&
                    !runner.task.mine &&
                    `${runner.task.requester?.displayName ?? "Someone"} · `}
                  <Link
                    to={`/containers/${encodeURIComponent(runner.id)}`}
                    className="hover:text-foreground hover:underline"
                  >
                    {runner.id}
                  </Link>
                </span>
              </div>
              {problem && <span className="shrink-0 text-negative">{problem}</span>}
              {runner.cpuPeakPercent !== null && (
                <span
                  className={cn(
                    "hidden shrink-0 tabular-nums sm:block",
                    runner.cpuPeakPercent >= 90 ? "text-negative" : "text-muted-foreground",
                  )}
                >
                  CPU peak {Math.round(runner.cpuPeakPercent)}%
                </span>
              )}
              {runner.memPeakMb !== null && (
                <span className="hidden shrink-0 text-muted-foreground tabular-nums sm:block">
                  memory peak {formatMemory(runner.memPeakMb)}
                  {runner.memLimitMb ? ` of ${formatMemory(runner.memLimitMb)}` : ""}
                </span>
              )}
              {end && (
                <span className="w-16 shrink-0 text-right font-mono tabular-nums">
                  {formatDuration(new Date(end).getTime() - new Date(runner.startedAt).getTime())}
                </span>
              )}
              <span className="w-16 shrink-0 text-right text-muted-foreground tabular-nums">
                {clock
                  ? formatClock(runner.startedAt).slice(0, 5)
                  : formatAge(end ?? runner.startedAt, now)}
              </span>
            </li>
          );
        })}
    </ul>
  );
}
