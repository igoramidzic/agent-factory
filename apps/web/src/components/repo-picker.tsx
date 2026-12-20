import type {
  CatalogResponse,
  GitHubStatusResponse,
  GitLabStatusResponse,
  TaskDto,
} from "@af/core/api-contract";
import { ChevronsUpDownIcon, GitBranchIcon, LoaderIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useRepoLabel } from "@/lib/repo-label";
import type { SelectedRepo } from "@/lib/drafts";
import { cn } from "@/lib/utils";

/**
 * A repository a task can be given. `ref` when the factory already knows it (the
 * catalog, or a project picked before); `slug` alone for a GitLab project it has
 * not been given yet, which the composer adds before starting the task.
 */
export interface RepoChoice extends SelectedRepo {
  /** Lower-case GitLab path or catalog ref: one entry per repository. */
  key: string;
  description: string;
  /** Why it cannot be picked. */
  blocked?: string;
}

export interface RepoGroup {
  heading: string;
  choices: RepoChoice[];
}

const githubKey = (slug: string) =>
  "github:" +
  slug
    .toLowerCase()
    .replace(/^(https:\/\/github\.com\/|git@github\.com:)/, "")
    .replace(/\.git$/, "");
const selectedKey = (value: SelectedRepo | null) =>
  value?.provider === "github" ? githubKey(value.slug) : value?.slug.toLowerCase();
export function repositoryLabel(repo: SelectedRepo, label: (slug: string) => string) {
  return repo.ref && repo.slug.startsWith("/")
    ? repo.ref.tla + "/" + repo.ref.repo
    : label(repo.slug);
}
const matches = (choice: RepoChoice, search: string) =>
  search === "" ||
  `${choice.slug} ${choice.ref?.tla ?? ""}/${choice.ref?.repo ?? ""} ${choice.description}`
    .toLowerCase()
    .includes(search);

/**
 * The three groups: repositories of the person's recent tasks, newest first; the
 * rest they can work on; and GitLab projects they can see but not push to.
 */
export function groupRepos({
  tasks,
  catalog,
  gitlab,
  github,
  search,
  selected = [],
}: {
  selected?: SelectedRepo[];
  tasks: TaskDto[];
  catalog: CatalogResponse | undefined;
  github?: GitHubStatusResponse;
  gitlab: GitLabStatusResponse | undefined;
  search: string;
}): RepoGroup[] {
  const needle = search.trim().toLowerCase();
  const seen = new Set<string>();
  const byRef = new Map<string, RepoChoice>();
  const bySlug = new Map<string, RepoChoice>();

  for (const tla of catalog?.tlas ?? []) {
    for (const repo of tla.repos) {
      const isGithub =
        repo.scmProvider === "github" ||
        (repo.scmProvider === "git" &&
          /^(https:\/\/github\.com\/|git@github\.com:)/i.test(repo.slug));
      const choice: RepoChoice = {
        key: isGithub ? githubKey(repo.slug) : repo.slug.toLowerCase(),
        ...(isGithub && { provider: "github" as const }),
        slug: repo.slug,
        description: repo.description,
        ref: { tla: tla.key, repo: repo.name },
      };
      byRef.set(`${tla.key}/${repo.name}`, choice);
      if (!bySlug.has(choice.key)) bySlug.set(choice.key, choice);
    }
  }

  const blocked = new Set(
    gitlab?.projects
      .filter((project) => {
        // In a chat with a working copy, a saved project is read-only
        // evidence. Discovery alone never grants access.
        const source = selected.length > 0 && bySlug.has(project.slug.toLowerCase());
        return (!project.canPush && !source) || !project.defaultBranch || project.archived;
      })
      .map((project) => project.slug.toLowerCase()),
  );
  const recent: RepoChoice[] = [];
  for (const task of tasks) {
    if (!task.tla || !task.repo) continue;
    const choice = byRef.get(`${task.tla}/${task.repo}`);
    if (!choice || seen.has(choice.key) || blocked.has(choice.key)) continue;
    seen.add(choice.key);
    if (matches(choice, needle)) recent.push(choice);
  }

  const yours: RepoChoice[] = [];
  const others: RepoChoice[] = [];
  for (const project of gitlab?.projects ?? []) {
    const key = project.slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const choice: RepoChoice = bySlug.get(key) ?? {
      key,
      description: project.description,
      slug: project.slug,
    };
    // GitLab has already searched these.
    if (!blocked.has(key)) {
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
  for (const choice of bySlug.values()) {
    if (seen.has(choice.key) || !matches(choice, needle)) continue;
    seen.add(choice.key);
    yours.push(choice);
  }

  const discovered: RepoChoice[] = [];
  for (const project of github?.projects ?? []) {
    const key = githubKey(project.slug);
    if (bySlug.has(key)) continue;
    const choice: RepoChoice = {
      key,
      slug: project.slug,
      description: project.description,
      provider: "github",
    };
    if (!matches(choice, needle)) continue;
    const blocked = project.archived
      ? "Archived"
      : !project.defaultBranch
        ? "No default branch"
        : !project.canPush
          ? "No push access"
          : undefined;
    if (blocked) others.push({ ...choice, blocked });
    else discovered.push(choice);
  }
  return [
    { heading: "Recently used", choices: recent },
    { heading: "You can work on", choices: yours },
    { heading: "GitHub", choices: discovered },
    { heading: "No access to push", choices: others },
  ]
    .map((group) => ({
      ...group,
      choices: group.choices.filter(
        (choice) =>
          !selected.some(
            (repo) =>
              selectedKey(repo) === choice.key ||
              (repo.ref && repo.ref.tla === choice.ref?.tla && repo.ref.repo === choice.ref.repo),
          ),
      ),
    }))
    .filter((group) => group.choices.length > 0);
}

function ChoiceText({
  repo,
  github,
  note,
}: {
  repo: SelectedRepo;
  github: boolean;
  note?: string;
}) {
  const label = useRepoLabel();
  const name = repositoryLabel(repo, label);
  return (
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="wrap-anywhere whitespace-normal font-mono" title={repo.slug}>
        {name}
        {github && <span className="ml-2 font-sans text-xs text-muted-foreground">GitHub</span>}
      </span>
      {note && note !== name && (
        <span className="truncate text-[0.6875rem] text-muted-foreground">{note}</span>
      )}
    </span>
  );
}

/**
 * A searchable list of repositories, the shadcn combobox: type to search, arrows to move
 * and Enter or a click to pick. Searching is done by the caller, so the list shows
 * `groups` as given. With `picked`, it is a multi-select: what is picked stays at the
 * top, checked, and picking it again takes it out.
 */
export function RepoPicker({
  open,
  onOpenChange,
  disabled,
  invalid,
  value,
  onChange,
  picked,
  onRemove,
  full = false,
  groups,
  search,
  onSearch,
  loading,
  problem,
  inline = false,
  githubAccount,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  invalid: boolean;
  value: SelectedRepo | null;
  onChange: (choice: RepoChoice) => void;
  /** Repositories already chosen, in order: the first is the one edits go to. */
  picked?: SelectedRepo[];
  onRemove?: (index: number) => void;
  /** No more can be added: only what is picked can still be changed. */
  full?: boolean;
  groups: RepoGroup[];
  search: string;
  onSearch: (search: string) => void;
  loading: boolean;
  githubAccount?: string;
  inline?: boolean;
  problem: string | null;
}) {
  const chose = useRef(false);
  const label = useRepoLabel();
  const current = selectedKey(value);
  const contents = (
    <Command
      shouldFilter={false}
      loop
      label="Search repositories"
      className="min-w-0 bg-transparent"
    >
      <CommandInput
        aria-label="Search repositories"
        placeholder="Search repositories"
        value={search}
        onValueChange={onSearch}
      />
      <CommandList>
        {!groups.length && (
          <div role="status" className="py-6 text-center text-xs">
            {loading ? (
              <LoaderIcon
                aria-label="Loading repositories"
                className="mx-auto size-4 animate-spin"
              />
            ) : search.trim() ? (
              "No repository matches."
            ) : picked?.length ? (
              "No other repositories."
            ) : (
              "No repositories yet."
            )}
          </div>
        )}
        {!!picked?.length && (
          <CommandGroup heading="Selected">
            {picked.map((repo, index) => (
              <CommandItem
                key={"picked:" + repo.slug}
                value={"picked:" + repo.slug}
                data-checked
                aria-checked
                disabled={disabled}
                onSelect={() => onRemove?.(index)}
              >
                <ChoiceText repo={repo} github={repo.provider === "github"} />
                <span className="shrink-0 border px-1 text-[0.625rem] text-muted-foreground">
                  {index ? "Read-only" : "Primary"}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {groups.map((group) => (
          <CommandGroup key={group.heading} heading={group.heading}>
            {group.choices.map((choice) => (
              <CommandItem
                key={choice.key}
                value={choice.key}
                data-checked={current === choice.key}
                aria-checked={picked ? false : current === choice.key}
                disabled={disabled || full || choice.blocked !== undefined}
                onSelect={() => {
                  chose.current = true;
                  onChange(choice);
                  if (!inline) onOpenChange(false);
                  onSearch("");
                }}
              >
                <ChoiceText
                  repo={choice}
                  github={choice.provider === "github" && group.heading !== "GitHub"}
                  note={choice.blocked ?? choice.description}
                />
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {full && (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">
            That is the most a chat can include. Take one out to add another.
          </p>
        )}
        {problem && <p className="px-2 py-2 text-xs break-words text-destructive">{problem}</p>}
      </CommandList>
      {/* Below the list: it arrives after the results, and must not push them away. */}
      {githubAccount && (
        <div className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />{" "}
          <span className="truncate">GitHub · @{githubAccount}</span>
        </div>
      )}
    </Command>
  );
  if (inline) return contents;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) onSearch("");
        onOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          disabled={disabled}
          aria-label={value ? `Repository: ${value.slug}` : "Choose repository"}
          aria-invalid={invalid}
          aria-describedby={invalid ? "repo-required" : undefined}
          title={value?.slug}
          type="button"
          variant="outline"
          aria-expanded={open}
          className="h-auto min-h-8 min-w-0 shrink py-1 text-left font-normal"
        >
          <GitBranchIcon className="text-muted-foreground" />
          <span className={cn("wrap-anywhere whitespace-normal", value && "font-mono")}>
            {value ? label(value.slug) : "Choose repository"}
          </span>
          <ChevronsUpDownIcon className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-[min(28rem,var(--radix-popover-content-available-width))] p-0"
        aria-label="Choose repository"
        onCloseAutoFocus={(event) => {
          if (chose.current) event.preventDefault();
          chose.current = false;
        }}
      >
        {contents}
      </PopoverContent>
    </Popover>
  );
}
