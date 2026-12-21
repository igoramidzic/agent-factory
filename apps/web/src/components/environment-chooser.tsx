import type { CatalogResponse } from "@af/core/api-contract";
import { cn } from "cn";
import { LoaderIcon, SearchIcon, UsersIcon } from "lucide-react";
import { BrandMark } from "@/components/layout/brand-mark";
import { useRef, useState } from "react";
import type { RepoChoice } from "@/components/repo-picker";
import { useRepositoryOptions } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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

function fullName(repo: SelectedRepo) {
  const path = repo.slug
    .replace(/^(https:\/\/github\.com\/|git@github\.com:)/i, "")
    .replace(/\.git$/i, "");
  return /^[\w.-]+(?:\/[\w.-]+)+$/.test(path) ? path : choiceName(repo);
}

interface ChooseProps {
  catalog: CatalogResponse;
  initial: SelectedRepo[];
  busy: boolean;
  onStart: (choices: SelectedRepo[]) => void;
  onManual: (choices: SelectedRepo[]) => void;
  onCancel: () => void;
}

type Checklist = ReturnType<typeof useEnvironmentChecklist>;

function checklistRows(groups: Checklist["groups"]) {
  return groups
    .flatMap((group) => group.choices)
    .map((repo: RepoChoice) => {
      const name = fullName(repo);
      return { repo, name, owner: name.split("/")[0]! };
    });
}

/** Picks the account or team whose repositories the checklist shows. */
export function OwnerSelect({
  checklist,
  team,
  setTeam,
  busy,
  className,
}: {
  checklist: Checklist;
  team: string;
  setTeam: (team: string) => void;
  busy: boolean;
  className?: string;
}) {
  const owners = new Set(checklistRows(checklist.groups).map((row) => row.owner));
  if (team !== "*") owners.add(team);
  return (
    <Select value={team} onValueChange={setTeam} disabled={busy}>
      <SelectTrigger
        aria-label="Account or team"
        className={cn(
          "max-w-full border-transparent text-sm text-muted-foreground dark:bg-transparent",
          className,
        )}
      >
        <UsersIcon className="size-4" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-60 max-w-[80vw]">
        <SelectItem value="*">All accounts and teams</SelectItem>
        {[...owners].sort().map((owner) => (
          <SelectItem key={owner} value={owner}>
            <span className="truncate">{owner}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Searchable checkboxes for every repository the user can reach. */
export function RepositoryChecklist({
  checklist,
  team,
  busy,
}: {
  checklist: Checklist;
  team: string;
  busy: boolean;
}) {
  const [filter, setFilter] = useState("all");
  const list = useRef<HTMLDivElement>(null);
  const { groups, search, onSearch, loading, problem, unavailable, toggle } = checklist;
  const visible = checklistRows(groups).filter(
    ({ owner, repo }) =>
      (team === "*" || owner === team) && (filter === "all" || repo.checkedIndex !== undefined),
  );
  return (
    <section aria-label="Select repositories" className="grid min-w-0 grid-cols-1 gap-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Select repositories</h3>
        <Select value={filter} onValueChange={setFilter} disabled={busy}>
          <SelectTrigger
            aria-label="Show repositories"
            className="border-transparent text-sm text-muted-foreground dark:bg-transparent"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="selected">Selected</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          autoFocus
          type="search"
          aria-label="Search repositories"
          placeholder="Search"
          value={search}
          disabled={busy}
          onChange={(e) => onSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              list.current?.querySelector<HTMLInputElement>("input:enabled")?.focus();
            }
          }}
          className="h-9 pl-10 text-sm md:text-sm"
        />
      </div>
      <div
        ref={list}
        className="h-[clamp(8rem,calc(100dvh-27rem),16rem)] overflow-y-auto overscroll-contain [scrollbar-width:thin]"
      >
        {problem && (
          <p role="alert" className="p-2 text-xs text-destructive wrap-anywhere">
            {problem}
          </p>
        )}
        {!visible.length && (
          <p role="status" className="p-4 text-center text-muted-foreground">
            {loading
              ? "Loading repositories…"
              : search.trim() || team !== "*"
                ? "No repository matches."
                : filter === "selected"
                  ? "No repositories selected."
                  : "No repositories yet."}
          </p>
        )}
        {visible.map(({ repo, name }) => {
          const split = name.lastIndexOf("/") + 1;
          const disabled = busy || unavailable(repo);
          return (
            <label
              key={repo.key}
              className={cn(
                "flex min-h-8 items-center gap-3 px-3 py-1",
                disabled ? "opacity-50" : "cursor-pointer hover:bg-muted focus-within:bg-muted",
              )}
            >
              <input
                type="checkbox"
                aria-label={name}
                checked={repo.checkedIndex !== undefined}
                disabled={disabled}
                onChange={() => toggle(repo)}
                className="size-3.5 shrink-0 cursor-[inherit] accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              <span title={name} className="min-w-0 truncate">
                <span className="text-muted-foreground">{name.slice(0, split)}</span>
                {name.slice(split)}
              </span>
              {(!repo.slug || repo.blocked) && (
                <span className="ml-auto text-xs text-muted-foreground">
                  {!repo.slug ? "Unavailable" : repo.blocked}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </section>
  );
}

export function ChooseEnvironmentRepos({
  catalog,
  initial,
  busy,
  onStart,
  onManual,
  onCancel,
}: ChooseProps) {
  const [choices, change] = useState(initial);
  const [team, setTeam] = useState("*");
  const checklist = useEnvironmentChecklist({ catalog, choices, change });
  const { limit } = checklist;
  const ready =
    choices.length > 0 && choices.length <= limit && choices.every((repo) => !!repo.slug);
  return (
    <>
      <DialogHeader className="items-center gap-2 text-center">
        <BrandMark className="my-2 size-12 [@media(max-height:640px)]:my-0 [@media(max-height:640px)]:size-9" />
        <DialogTitle className="text-xl font-semibold tracking-tight sm:text-2xl">
          Create an environment
        </DialogTitle>
        <DialogDescription className="text-sm leading-relaxed text-balance">
          Boxes helps you set up your repositories in chat. Reuse that setup across chats.
        </DialogDescription>
        <OwnerSelect checklist={checklist} team={team} setTeam={setTeam} busy={busy} />
      </DialogHeader>
      <RepositoryChecklist checklist={checklist} team={team} busy={busy} />
      <DialogFooter className="flex-row flex-nowrap items-center gap-1.5">
        <div className="mr-auto grid min-w-0 text-muted-foreground max-sm:text-[11px]">
          <span aria-live="polite">
            {choices.length ? choices.length + " of " + limit + " selected" : "None selected"}
          </span>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-5 justify-start px-0 font-normal text-muted-foreground hover:text-foreground max-sm:text-[11px]"
            disabled={busy}
            onClick={() => onManual(choices)}
          >
            Manual setup
          </Button>
        </div>
        <Button
          type="button"
          variant="secondary"
          className="max-sm:px-2 max-sm:text-xs"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          className="max-sm:px-2 max-sm:text-xs"
          disabled={busy || !ready}
          onClick={() => onStart(choices)}
        >
          {busy && <LoaderIcon className="animate-spin" />}Get started
        </Button>
      </DialogFooter>
    </>
  );
}
