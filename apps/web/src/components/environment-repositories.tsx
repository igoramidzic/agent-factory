import type { CatalogResponse } from "@af/core/api-contract";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import type { RepoChoice } from "@/components/repo-picker";
import { useRepositoryOptions } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MAX_CONTEXT_REPOS, type SelectedRepo } from "@/lib/drafts";
import { choiceName } from "@/lib/environments";

const limit = MAX_CONTEXT_REPOS + 1;

interface Selection {
  catalog: CatalogResponse;
  choices: SelectedRepo[];
  change: (next: SelectedRepo[]) => void;
}

export function useEnvironmentChecklist({ catalog, choices, change }: Selection) {
  const options = useRepositoryOptions({
    catalog,
    catalogError: null,
    loading: false,
    selected: choices,
    chat: true,
    discoverGitHub: true,
    checklist: true,
  });
  const unavailable = (item: RepoChoice) =>
    item.checkedIndex === undefined && (!!item.blocked || choices.length >= limit);
  const toggle = (item: RepoChoice) => {
    if (unavailable(item)) return;
    const { slug, ref, provider, checkedIndex } = item;
    if (checkedIndex !== undefined) change(choices.filter((_, i) => i !== checkedIndex));
    else change([...choices, { slug, ref, provider }]);
  };
  return { ...options, unavailable, toggle, limit };
}

function Checklist(props: Selection) {
  const { groups, search, onSearch, loading, problem, unavailable, toggle } =
    useEnvironmentChecklist(props);
  return (
    <Command
      shouldFilter={false}
      loop
      label="Search repositories"
      className="min-h-0 bg-transparent"
    >
      <CommandInput
        aria-label="Search repositories"
        placeholder="Search repositories"
        value={search}
        onValueChange={onSearch}
      />
      <CommandList aria-multiselectable className="min-h-0 flex-1">
        {!groups.length && (
          <p role="status" className="p-4 text-center text-muted-foreground">
            {loading
              ? "Loading repositories…"
              : search.trim()
                ? "No repository matches."
                : "No repositories yet."}
          </p>
        )}
        {groups.map((group) => (
          <CommandGroup key={group.heading} heading={group.heading}>
            {group.choices.map((repo) => {
              const { key, checkedIndex, blocked, slug } = repo;
              const checked = checkedIndex !== undefined;
              return (
                <CommandItem
                  key={key}
                  value={key}
                  aria-checked={checked}
                  disabled={unavailable(repo)}
                  onSelect={() => toggle(repo)}
                >
                  <span
                    aria-hidden="true"
                    className={
                      checked
                        ? "grid size-3.5 shrink-0 place-items-center bg-primary text-primary-foreground"
                        : "size-3.5 shrink-0 border border-muted-foreground/60"
                    }
                  >
                    {checked && <CheckIcon className="size-3" />}
                  </span>
                  <span className="min-w-0 truncate" title={choiceName(repo)}>
                    {choiceName(repo)}
                  </span>
                  {!slug ? (
                    <span className="text-destructive">Unavailable</span>
                  ) : (
                    blocked && <span className="text-muted-foreground">{blocked}</span>
                  )}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
        {problem && (
          <p role="alert" className="px-2 py-2 text-destructive wrap-anywhere">
            {problem}
          </p>
        )}
      </CommandList>
    </Command>
  );
}

export function EnvironmentRepositories({
  catalog,
  choices,
  change,
  target,
  setTarget,
  disabled,
}: Selection & {
  target: number;
  setTarget: (index: number) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const summary = useId();
  const missing = choices.some((repo) => !repo.slug);
  const selected = choices[target];
  function update(next: SelectedRepo[]) {
    // Removing the working repository must never silently promote a read-only source.
    setTarget(choices.length ? (selected ? next.indexOf(selected) : -1) : 0);
    change(next);
  }
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <div className="flex items-center justify-between">
          Repositories
          <span className={missing ? "text-destructive" : "text-muted-foreground"}>
            {missing ? "Remove unavailable entries" : choices.length + " / " + limit}
          </span>
        </div>
        <Popover modal open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              role="combobox"
              aria-label="Repositories"
              aria-expanded={open}
              aria-describedby={summary}
              disabled={disabled}
              variant="outline"
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setOpen(true);
                }
              }}
              className="min-w-0 justify-between border-input bg-transparent font-normal"
            >
              <span
                id={summary}
                className={choices.length ? "truncate" : "truncate text-muted-foreground"}
              >
                {choices.length ? choices.map(choiceName).join(", ") : "Select repositories"}
              </span>
              <ChevronDownIcon className="text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            collisionPadding={10}
            aria-label="Choose repositories"
            className="h-[min(19rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) gap-0 overflow-hidden p-0"
          >
            <Checklist catalog={catalog} choices={choices} change={update} />
            <div className="flex shrink-0 items-center gap-2 border-t px-2 py-1.5">
              <span className="mr-auto text-muted-foreground" aria-live="polite">
                {choices.length} of {limit} selected
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!choices.length}
                onClick={() => update([])}
              >
                Clear
              </Button>
              <Button type="button" size="sm" onClick={() => setOpen(false)}>
                Done
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <span>Default repository</span>
        <Select
          value={selected ? String(target) : ""}
          onValueChange={(value) => setTarget(Number(value))}
          disabled={disabled || !choices.length}
        >
          <SelectTrigger aria-label="Default repository" className="w-full min-w-0">
            <SelectValue placeholder="Choose a working repository">
              {selected && <span className="truncate">{choiceName(selected)}</span>}
            </SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
            {choices.map((repo, i) => (
              <SelectItem key={choiceName(repo)} value={String(i)} disabled={!repo.slug}>
                <span className="min-w-0 wrap-anywhere">{choiceName(repo)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground">
          You can choose more edit targets when starting a chat.
        </p>
      </div>
    </>
  );
}
