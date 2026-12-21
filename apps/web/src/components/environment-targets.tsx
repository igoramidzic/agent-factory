import type { CatalogResponse, EnvironmentThread } from "@af/core/api-contract";
import { GitBranchIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SelectedRepo } from "@/lib/drafts";
import { choiceName, repoLabel } from "@/lib/environments";

export function EnvironmentTargets({
  catalog,
  repositories,
  targets,
  setTargets,
}: {
  catalog: CatalogResponse;
  repositories: SelectedRepo[];
  targets: string[];
  setTargets: (targets: string[]) => void;
}) {
  if (
    repositories.length < 2 ||
    !catalog.editingAvailable ||
    !catalog.executionAvailable ||
    !catalog.chatModes
  )
    return null;
  const writable = (repo: SelectedRepo) =>
    catalog.tlas
      .find((t) => t.key === repo.ref?.tla)
      ?.repos.some((r) => r.name === repo.ref?.repo && r.slug === repo.slug && !r.readOnly);
  const primary = writable(repositories[0]!);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Also edit</DropdownMenuLabel>
      {repositories.slice(1).map((repo) => {
        const name = choiceName(repo);
        const selected = targets.includes(name);
        return (
          <DropdownMenuCheckboxItem
            key={name}
            checked={selected}
            disabled={!selected && (!primary || !writable(repo))}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(value) =>
              setTargets(value ? [...targets, name] : targets.filter((x) => x !== name))
            }
          >
            <span className="min-w-0 wrap-anywhere">{repoLabel(repo)}</span>
            {!writable(repo) && <span className="ml-auto text-muted-foreground">Read-only</span>}
          </DropdownMenuCheckboxItem>
        );
      })}
      <p className="px-2 py-1.5 text-xs text-muted-foreground">
        {primary
          ? "Each edit target gets a linked chat and a separate review. Unchecked repositories provide context."
          : "Choose a writable primary repository first."}
      </p>
    </>
  );
}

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
