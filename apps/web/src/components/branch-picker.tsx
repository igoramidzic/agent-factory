import type { ChatRepository, TaskDetailDto } from "@af/core/api-contract";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitBranchIcon,
  LoaderIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { chatPickerContentClass } from "@/components/chat-repositories";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBranches, useDefaultBranch, type useSwitchBranch } from "@/hooks/use-branches";
import { repoKey } from "@/lib/format";
import { repoRefLabel } from "@/lib/projects";
import { isActive } from "@/lib/task-list";

export interface BranchedRepository {
  ref: ChatRepository;
  /** Absent for a default branch whose name is not known yet. */
  branch: string | undefined;
  /** The chat's work is on this branch, so it stays there. */
  fixed?: boolean | undefined;
}

type Choose = (index: number, branch: string, isDefault: boolean) => void;

/** The name of a default branch is only asked for where it is shown. */
function useBranchName({ ref, branch }: BranchedRepository, shown = true) {
  const name = useDefaultBranch(ref, shown && !branch);
  return branch ?? name;
}

const UNNAMED = "Default branch";
const noteClass = "px-2.5 py-2 text-xs text-muted-foreground";

/** The branches of one repository, to choose where work starts. */
function BranchOptions({
  repository,
  onChoose,
}: {
  repository: BranchedRepository;
  onChoose: (branch: string, isDefault: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const list = useBranches(repository.ref, search);
  const current = repository.branch ?? list.default;
  const empty = !list.branches.length;
  return (
    <Command
      shouldFilter={false}
      loop
      label="Search branches"
      className="min-h-0 min-w-0 bg-transparent"
    >
      <CommandInput
        autoFocus
        aria-label="Search branches"
        placeholder="Search branches"
        value={search}
        onValueChange={setSearch}
      />
      {/* A long list keeps its height: shrinking, it would jump to the other side of the button. */}
      <CommandList aria-busy={list.loading} className={list.long ? "h-72 min-h-0" : undefined}>
        {!list.failed && (
          <CommandGroup>
            {list.branches.map((name) => (
              <CommandItem
                key={name}
                value={name}
                aria-checked={name === current}
                data-checked={name === current}
                onSelect={() => onChoose(name, name === list.default)}
              >
                <span className="min-w-0 truncate" title={name}>
                  {name}
                </span>
                {name === list.default && (
                  <span className="shrink-0 text-muted-foreground">Default</span>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {list.failed ? (
          <div role="alert" className="flex items-center justify-between gap-2 p-2 text-xs">
            Could not load branches.
            <Button type="button" variant="outline" size="sm" onClick={list.retry}>
              Retry
            </Button>
          </div>
        ) : (
          empty && (
            <div role="status" className="py-6 text-center text-xs text-muted-foreground">
              {list.loading ? "Loading branches…" : "No matching branches."}
            </div>
          )
        )}
      </CommandList>
      {list.more && !list.failed && !empty && (
        <p className={noteClass + " border-t"}>Search to find more branches.</p>
      )}
    </Command>
  );
}

function RepositoryRow({
  repository,
  focused,
  onOpen,
}: {
  repository: BranchedRepository;
  /** Its branches were just open. */
  focused: boolean;
  /** Absent where the branch can't change. */
  onOpen: (() => void) | undefined;
}) {
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focused) row.current?.focus();
  }, [focused]);
  const label = repoRefLabel(repository.ref);
  const branch = useBranchName(repository) ?? UNNAMED;
  const text = (
    <>
      <span className="max-w-3/5 shrink-0 truncate" title={label}>
        {label}
      </span>
      <span className="ml-auto truncate text-muted-foreground" title={branch}>
        {branch}
      </span>
    </>
  );
  const className = "flex w-full min-w-0 items-center gap-3 px-2.5 py-1.5 text-left text-xs";
  return (
    <li>
      {onOpen ? (
        <button
          ref={row}
          type="button"
          onClick={onOpen}
          className={className + " outline-hidden hover:bg-accent focus-visible:bg-accent"}
        >
          {text}
          <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
        </button>
      ) : (
        <div className={className}>
          {text}
          {/* Keeps the names in line with the rows that open. */}
          <span aria-hidden="true" className="size-3.5 shrink-0" />
        </div>
      )}
    </li>
  );
}

/**
 * The branch that work starts from, or is on, for every repository of a chat behind one button.
 * It says the branch of the repository the chat works in, and how many others there are.
 */
export function BranchPicker({
  repositories,
  onChoose,
  locked,
  pending = false,
  disabled = false,
}: {
  /** The first is the one the chat works in. */
  repositories: BranchedRepository[];
  onChoose: Choose;
  /** Why no branch can change now. */
  locked?: string | undefined;
  /** A choice is being made. */
  pending?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  /** The repository whose branches are listed, where there are several. */
  const [listed, list] = useState<number>();
  const [left, leave] = useState<number>();
  const [first, ...others] = repositories;
  const name = useBranchName(first!) ?? UNNAMED;
  const free = (repository: BranchedRepository) => !locked && !pending && !repository.fixed;
  const single = !others.length;
  const shown = single && free(first!) ? 0 : listed;
  const repository = shown === undefined ? undefined : repositories[shown];
  const every = repositories
    .map((entry, i) => repoRefLabel(entry.ref) + ": " + ((i ? entry.branch : name) ?? UNNAMED))
    .join(", ");
  const note =
    locked ??
    (single && first!.fixed
      ? "This chat has work on this branch, so it stays here. Start a new chat to work from another one."
      : repositories.some((entry) => entry.fixed)
        ? "A repository this chat has work in stays on its branch."
        : undefined);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        list(undefined);
        leave(undefined);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          title={single ? name : every}
          aria-label={single ? "Branch, " + name : "Branches, " + every}
          aria-busy={pending}
          className="max-w-full min-w-0 shrink font-normal text-foreground hover:bg-foreground/5 aria-expanded:bg-foreground/5 dark:hover:bg-foreground/5 dark:aria-expanded:bg-foreground/5"
        >
          {pending ? (
            <LoaderIcon className="size-3.5 motion-safe:animate-spin" />
          ) : (
            <GitBranchIcon className="size-3.5" />
          )}
          <span className="truncate">{name}</span>
          {!single && <span className="shrink-0 text-muted-foreground">+{others.length}</span>}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        aria-label={single ? "Branch" : "Branches"}
        className={chatPickerContentClass + " max-w-sm"}
      >
        {repository && free(repository) ? (
          <>
            {!single && (
              <button
                type="button"
                aria-label="Back to repositories"
                onClick={() => {
                  leave(shown);
                  list(undefined);
                }}
                className="flex min-w-0 items-center gap-2 border-b px-2.5 py-1.5 text-left text-xs font-medium outline-hidden hover:bg-accent focus-visible:bg-accent"
              >
                <ArrowLeftIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{repoRefLabel(repository.ref)}</span>
              </button>
            )}
            <BranchOptions
              key={shown}
              repository={repository}
              onChoose={(branch, isDefault) => {
                if (branch !== (repository.branch ?? (isDefault ? branch : undefined)))
                  onChoose(shown!, branch, isDefault);
                // With several, the others may be next.
                if (single) setOpen(false);
                else {
                  leave(shown);
                  list(undefined);
                }
              }}
            />
          </>
        ) : (
          <>
            <ul className="no-scrollbar min-h-0 overflow-y-auto">
              {repositories.map((entry, i) => (
                <RepositoryRow
                  key={repoKey(entry.ref)}
                  repository={entry}
                  focused={left === i}
                  onOpen={free(entry) ? () => list(i) : undefined}
                />
              ))}
            </ul>
            {note && <p className={noteClass + " border-t"}>{note}</p>}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The branches a chat is on. They can change until the chat has work of its own there. */
export function ChatBranches({
  task,
  switching,
  busy,
}: {
  task: TaskDetailDto;
  switching: ReturnType<typeof useSwitchBranch>;
  /** Something is on its way to the chat. */
  busy: boolean;
}) {
  const { repositories = [], branches } = task.chat ?? {};
  if (!repositories.length || branches?.length !== repositories.length) return null;
  const chosen = switching.isPending ? switching.variables : undefined;
  return (
    <BranchPicker
      repositories={repositories.map(({ tla, repo }, i) => ({
        ref: { tla, repo },
        branch: (chosen?.index === i ? chosen.branch : branches[i]!.name) ?? undefined,
        fixed: branches[i]!.fixed,
      }))}
      locked={
        isActive(task) || busy ? "You can switch branches once the reply is finished." : undefined
      }
      pending={switching.isPending}
      onChoose={(index, branch) => switching.mutate({ index, branch })}
    />
  );
}
