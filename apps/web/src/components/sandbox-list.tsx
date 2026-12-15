import type { SandboxDto } from "@af/core/api-contract";
import { ContainerIcon, OctagonXIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { StatusBadge } from "@/components/status-badge";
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
import { useKillSandbox } from "@/hooks/use-sandboxes";
import { errorMessage, formatAge } from "@/lib/format";
import { cn } from "@/lib/utils";

function memory(sandbox: SandboxDto): string {
  if (sandbox.memUsedMb === null) return "–";
  const used =
    sandbox.memUsedMb >= 1024
      ? `${(sandbox.memUsedMb / 1024).toFixed(1)} GB`
      : `${Math.round(sandbox.memUsedMb)} MB`;
  return sandbox.memLimitMb ? `${used} / ${(sandbox.memLimitMb / 1024).toFixed(1)} GB` : used;
}

/** The task statuses a container can still be doing something for. */
const ACTIVE = ["queued", "running", "awaiting_input"];

/** The factory's containers, each with the task it serves and a way to kill it. */
export function SandboxList({
  sandboxes,
  runtime,
  now,
}: {
  sandboxes: readonly SandboxDto[];
  runtime: string;
  now: number;
}) {
  const kill = useKillSandbox();
  const [target, setTarget] = useState<SandboxDto | null>(null);
  const running = target?.task && ACTIVE.includes(target.task.status);

  const confirm = () => {
    if (!target) return;
    const id = target.id;
    setTarget(null);
    kill.mutate(id, {
      onSuccess: () => toast.success(`Killed ${id}`),
      onError: (error) => toast.error(`Could not kill ${id}: ${errorMessage(error)}`),
    });
  };

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Container</TableHead>
            <TableHead>Task</TableHead>
            <TableHead className="hidden md:table-cell">Image</TableHead>
            <TableHead className="text-right">CPU</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Memory</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Started</TableHead>
            <TableHead className="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sandboxes.map((sandbox) => {
            const up = sandbox.status === "running";
            return (
              <TableRow key={sandbox.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <ContainerIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        up ? "text-positive" : "text-muted-foreground",
                      )}
                    />
                    <div className="grid min-w-0">
                      <span className="truncate font-mono text-xs">{sandbox.id}</span>
                      <span className="text-[0.6875rem] text-muted-foreground">
                        {sandbox.status}
                      </span>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="max-w-64">
                  {sandbox.task ? (
                    <div className="grid min-w-0 gap-1">
                      <Link
                        to={`/tasks/${sandbox.task.id}`}
                        className="truncate text-xs font-medium hover:underline"
                      >
                        {sandbox.task.title}
                      </Link>
                      <StatusBadge status={sandbox.task.status} />
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">No task: left behind</span>
                  )}
                </TableCell>
                <TableCell className="hidden max-w-56 md:table-cell">
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {sandbox.image}
                  </span>
                </TableCell>
                <TableCell className="text-right font-mono text-xs tabular-nums">
                  {sandbox.cpuPercent === null ? "–" : `${sandbox.cpuPercent.toFixed(0)}%`}
                </TableCell>
                <TableCell className="hidden text-right font-mono text-xs tabular-nums sm:table-cell">
                  {memory(sandbox)}
                </TableCell>
                <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums sm:table-cell">
                  {sandbox.createdAt ? formatAge(sandbox.createdAt, now) : "–"}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={
                      sandbox.task?.mine === false ||
                      (kill.isPending && kill.variables === sandbox.id)
                    }
                    onClick={() => setTarget(sandbox)}
                  >
                    <OctagonXIcon data-icon="inline-start" /> Kill
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Kill this container?</DialogTitle>
            <DialogDescription>
              {running
                ? `"${target.task?.title}" is still running in it and will be cancelled. Work it has not published is lost; send the task a message afterwards to start it again.`
                : `${target?.id} is removed with ${runtime}. Nothing is running in it for a task.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep it</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirm}>
              Kill
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
