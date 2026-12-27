import { RotateCcwIcon } from "lucide-react";
import type { ReactNode } from "react";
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
import { count, errorMessage } from "@/lib/format";

export { RotateCcwIcon as ResetIcon };

/** Nobody should empty the index by accident: chats go without it until it is read again. */
export function ResetDialog({
  open,
  onOpenChange,
  read,
  pending,
  error,
  onReset,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Repositories of which the index has something. */
  read: number;
  pending: boolean;
  error: unknown;
  onReset: () => void;
  /** What else this run would do. */
  children?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset the index?</DialogTitle>
          <DialogDescription>
            This starts a run that deletes what the index knows of{" "}
            {count(read, "repository", "repositories")} and reads everything again. That takes far
            longer than a usual run, and chats find a repository only once it was read again.
          </DialogDescription>
          <DialogDescription>
            The list of runs stays. If the code hosts cannot list all repositories, nothing is
            deleted.
          </DialogDescription>
          {children && <DialogDescription>{children}</DialogDescription>}
        </DialogHeader>
        {!!error && (
          <p role="alert" className="text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button variant="destructive" disabled={pending} onClick={onReset}>
            {pending ? "Starting…" : "Reset the index"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
