import type { SandboxDto } from "@af/core/api-contract";
import { OctagonXIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { StatusBadge } from "@/components/status-badge";
import { ContainerLink } from "@/components/container-link";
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
import { isActive } from "@/hooks/use-tasks";
import { errorMessage, formatAge, formatMemory } from "@/lib/format";

function memory(sandbox: SandboxDto): string {
  if (sandbox.memUsedMb === null) return "–";
  const used = formatMemory(sandbox.memUsedMb);
  return sandbox.memLimitMb ? `${used} / ${formatMemory(sandbox.memLimitMb)}` : used;
}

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
  const running = target?.task && isActive(target.task);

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
            <TableHead className="pl-4">Container</TableHead>
            <TableHead>Task</TableHead>
            <TableHead className="hidden md:table-cell">Image</TableHead>
            <TableHead className="hidden text-right sm:table-cell">CPU</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Memory</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Started</TableHead>
            <TableHead className="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sandboxes.map((sandbox) => {
            const up = sandbox.status === "running";
            return (
              <TableRow key={sandbox.id} className="relative">
                <TableCell className="w-0 pl-4">
                  <ContainerLink local id={sandbox.id} status={sandbox.status} />
                </TableCell>
                <TableCell className="w-full max-w-0">
                  {sandbox.task ? (
                    <div className="grid min-w-0 gap-1">
                      <Link
                        to={`/tasks/${sandbox.task.id}`}
                        className="relative z-10 w-fit max-w-full truncate text-xs font-medium hover:underline"
                      >
                        {sandbox.task.title}
                      </Link>
                      <StatusBadge
                        mine={sandbox.task.mine}
                        starting={up}
                        status={sandbox.task.status}
                      />
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">No task</span>
                  )}
                </TableCell>
                <TableCell className="hidden max-w-40 md:table-cell">
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {sandbox.image}
                  </span>
                </TableCell>
                <TableCell className="hidden text-right sm:table-cell font-mono text-xs tabular-nums">
                  {sandbox.cpuPercent === null ? "–" : `${sandbox.cpuPercent.toFixed(0)}%`}
                </TableCell>
                <TableCell className="hidden text-right font-mono text-xs tabular-nums sm:table-cell">
                  {memory(sandbox)}
                </TableCell>
                <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums sm:table-cell">
                  {sandbox.createdAt ? formatAge(sandbox.createdAt, now) : "–"}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  <Button
                    variant="outline"
                    size="xs"
                    className="relative z-10"
                    aria-label="Kill container"
                    disabled={
                      sandbox.task?.mine === false ||
                      (kill.isPending && kill.variables === sandbox.id)
                    }
                    onClick={() => setTarget(sandbox)}
                  >
                    <OctagonXIcon /> <span className="hidden sm:inline">Kill</span>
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
