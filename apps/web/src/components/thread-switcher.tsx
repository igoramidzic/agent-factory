import type { EnvironmentThread } from "@af/core/api-contract";
import { GitBranchIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function ThreadSwitcher({ threads, id }: { threads: EnvironmentThread[]; id: string }) {
  const selected = threads.find((t) => t.taskId === id);
  if (!selected || threads.length < 2) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-7 min-w-0 max-w-36 text-xs"
          aria-label={"Switch repository, " + selected.repo}
        >
          <GitBranchIcon className="size-3.5" />
          <span className="hidden truncate sm:inline">{selected.repo}</span>
          <span className="sm:hidden">{threads.length}</span>
          <ChevronDownIcon className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>Linked chats</DropdownMenuLabel>
        {threads.map((t) => (
          <DropdownMenuItem asChild key={t.taskId}>
            <Link to={"/c/" + t.taskId} aria-current={id === t.taskId ? "page" : undefined}>
              <span className="min-w-0 wrap-anywhere">
                {t.tla}/{t.repo}
              </span>
              {id === t.taskId && <CheckIcon className="ml-auto" />}
            </Link>
          </DropdownMenuItem>
        ))}
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          Follow-ups and approvals apply to the current repository.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
