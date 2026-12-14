import type { CatalogResponse, GitLabStatusResponse, TaskDto } from "@af/core/api-contract";
import { CheckIcon, ChevronsUpDownIcon, LoaderIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * A repository a task can be given. `ref` when the factory already knows it (the
 * catalog, or a project picked before); `slug` alone for a GitLab project it has
 * not been given yet, which the dialog adds before starting the task.
 */
export interface RepoChoice {
  /** Lower-case GitLab path or catalog ref: one entry per repository. */
  key: string;
  label: string;
  description: string;
  ref?: { tla: string; repo: string };
  slug?: string;
  /** Why it cannot be picked. */
  blocked?: string;
}

export interface RepoGroup {
  heading: string;
  choices: RepoChoice[];
}

const matches = (choice: RepoChoice, search: string) =>
  search === "" ||
  `${choice.label} ${choice.slug ?? ""} ${choice.description}`.toLowerCase().includes(search);

/**
 * The three groups: repositories of the person's recent tasks, newest first; the
 * rest they can work on; and GitLab projects they can see but not push to.
 */
export function groupRepos({
  tasks,
  catalog,
  gitlab,
  search,
}: {
  tasks: TaskDto[];
  catalog: CatalogResponse | undefined;
  gitlab: GitLabStatusResponse | undefined;
  search: string;
}): RepoGroup[] {
  const needle = search.trim().toLowerCase();
  const seen = new Set<string>();
  const known = new Map<string, RepoChoice>();

  for (const tla of catalog?.tlas ?? []) {
    for (const repo of tla.repos) {
      const choice: RepoChoice = {
        key: repo.slug.toLowerCase(),
        label: repo.slug,
        description: repo.description,
        ref: { tla: tla.key, repo: repo.name },
      };
      known.set(`${tla.key}/${repo.name}`, choice);
      if (!known.has(choice.key)) known.set(choice.key, choice);
    }
  }

  const recent: RepoChoice[] = [];
  for (const task of tasks) {
    if (!task.tla || !task.repo) continue;
    const choice = known.get(`${task.tla}/${task.repo}`);
    if (!choice || seen.has(choice.key)) continue;
    seen.add(choice.key);
    if (matches(choice, needle)) recent.push(choice);
  }

  const yours: RepoChoice[] = [];
  const others: RepoChoice[] = [];
  for (const project of gitlab?.projects ?? []) {
    const key = project.slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const choice: RepoChoice = known.get(key) ?? {
      key,
      label: project.slug,
      description: project.description,
      slug: project.slug,
    };
    // GitLab has already searched these.
    if (project.canPush && project.defaultBranch) {
      yours.push(choice);
    } else {
      others.push({
        ...choice,
        ref: undefined,
        blocked: project.archived
          ? "Archived"
          : !project.defaultBranch
            ? "Empty: no branch yet"
            : `Your role is ${project.role}: pushing needs Developer`,
      });
    }
  }
  // What the catalog lists that GitLab did not: another host, or not in this search.
  for (const choice of new Set(known.values())) {
    if (seen.has(choice.key) || !matches(choice, needle)) continue;
    seen.add(choice.key);
    yours.push(choice);
  }

  return [
    { heading: "Recently used", choices: recent },
    { heading: "You can work on", choices: yours },
    { heading: "No access to push", choices: others },
  ].filter((group) => group.choices.length > 0);
}

/**
 * shadcn's combobox: a popover with a command list. GitLab does the searching, so
 * the list's own filter is off.
 */
export function RepoPicker({
  id,
  value,
  onChange,
  groups,
  search,
  onSearch,
  loading,
  problem,
}: {
  id: string;
  value: RepoChoice | null;
  onChange: (choice: RepoChoice | null) => void;
  groups: RepoGroup[];
  search: string;
  onSearch: (search: string) => void;
  loading: boolean;
  problem: string | null;
}) {
  const [open, setOpen] = useState(false);
  // With its own filter off, cmdk keeps the old highlight: move it to the first match.
  const first =
    search.trim() === ""
      ? "auto"
      : (groups.flatMap((group) => group.choices).find((choice) => !choice.blocked)?.key ?? "");
  const [highlighted, setHighlighted] = useState(first);
  useEffect(() => setHighlighted(first), [first]);
  const pick = (choice: RepoChoice | null) => {
    onChange(choice);
    setOpen(false);
    onSearch("");
  };
  const selected = value?.key ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          <span className={cn("truncate", value && "font-mono")}>
            {value?.label ?? "Auto-detect"}
          </span>
          <ChevronsUpDownIcon className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-0">
        <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted}>
          <CommandInput placeholder="Search repositories" value={search} onValueChange={onSearch} />
          <CommandList>
            <CommandEmpty>
              {loading ? (
                <LoaderIcon className="mx-auto size-4 animate-spin" />
              ) : search.trim() ? (
                "No repository matches."
              ) : (
                "No repositories yet."
              )}
            </CommandEmpty>
            {search.trim() === "" && (
              <CommandGroup>
                <CommandItem value="auto" onSelect={() => pick(null)}>
                  <CheckIcon className={cn(selected !== null && "invisible")} />
                  Auto-detect
                </CommandItem>
              </CommandGroup>
            )}
            {groups.map((group) => (
              <CommandGroup key={group.heading} heading={group.heading}>
                {group.choices.map((choice) => (
                  <CommandItem
                    key={choice.key}
                    value={choice.key}
                    disabled={choice.blocked !== undefined}
                    onSelect={() => pick(choice)}
                  >
                    <CheckIcon className={cn(selected !== choice.key && "invisible")} />
                    <div className="grid min-w-0 gap-0.5">
                      <span className="truncate font-mono">{choice.label}</span>
                      {(choice.blocked ?? choice.description) && (
                        <span className="truncate text-[0.6875rem] text-muted-foreground">
                          {choice.blocked ?? choice.description}
                        </span>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {problem && <p className="px-2 py-2 text-xs break-words text-destructive">{problem}</p>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
