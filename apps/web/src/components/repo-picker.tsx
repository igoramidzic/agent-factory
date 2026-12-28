import type {
  CatalogResponse,
  GitHubStatusResponse,
  GitLabStatusResponse,
  TaskDto,
} from "@af/core/api-contract";
import { GitBranchIcon, LoaderIcon } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SelectedRepo } from "@/lib/drafts";
import { repoLabel } from "@/lib/projects";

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
  /** Where it stands among the repositories already chosen, in a checklist. */
  checkedIndex?: number;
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
const matches = (choice: RepoChoice, search: string) =>
  search === "" ||
  `${choice.slug} ${choice.ref?.tla ?? ""}/${choice.ref?.repo ?? ""} ${choice.description}`
    .toLowerCase()
    .includes(search);

/**
 * Repositories of the person's recent tasks, newest first; the rest they can work on;
 * GitHub projects not used before; and projects they can see but not push to. With
 * `selected`, the groups of a checklist, which keeps what is chosen in its place.
 */
export function groupRepos({
  tasks,
  catalog,
  gitlab,
  github,
  search,
  selected,
  chat = false,
}: {
  chat?: boolean;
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
        const source = !!selected?.length && bySlug.has(project.slug.toLowerCase());
        if (chat && catalog?.readOnlyChats) return !project.defaultBranch;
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
  const groups: RepoGroup[] = [
    { heading: "Recently used", choices: recent },
    { heading: "You can work on", choices: yours },
    { heading: "GitHub", choices: discovered },
    { heading: "No access to push", choices: others },
  ];
  if (selected) {
    const present = new Set<number>();
    for (const choice of groups.flatMap((group) => group.choices)) {
      const index = selected.findIndex(
        (repo) =>
          selectedKey(repo) === choice.key ||
          (repo.ref && repo.ref.tla === choice.ref?.tla && repo.ref.repo === choice.ref.repo),
      );
      if (index < 0) continue;
      choice.checkedIndex = index;
      present.add(index);
    }
    // A removed catalog entry or a remote result outside the current page
    // still needs a way to be unchecked.
    const extras = selected.flatMap((repo, index) => {
      const choice = { ...repo, key: "picked:" + index, checkedIndex: index, description: "" };
      return present.has(index) || !matches(choice, needle) ? [] : [choice];
    });
    groups.unshift({ heading: "Selected", choices: extras });
  }
  return groups.filter((group) => group.choices.length > 0);
}

function ChoiceText({ repo, note }: { repo: SelectedRepo; note?: string }) {
  const name = repoLabel(repo);
  return (
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="truncate" title={repo.slug}>
        {name}
      </span>
      {note && note !== name && (
        <span className="truncate text-[0.6875rem] text-muted-foreground">{note}</span>
      )}
    </span>
  );
}

/** GitLab is a plugin here, and its projects are missing until the person connects it. */
export function ConnectGitLabHint() {
  return (
    <p className="px-2 py-2 text-xs text-muted-foreground">
      <Link to="/settings/plugins" className="text-foreground underline underline-offset-4">
        Connect GitLab
      </Link>{" "}
      to work on your projects there.
    </p>
  );
}

/**
 * A searchable list of repositories, the shadcn combobox: type to search, arrows to move
 * and Enter or a click to pick. Searching is done by the caller, so the list shows
 * `groups` as given.
 */
export function RepoPicker({
  open,
  onOpenChange,
  disabled,
  value,
  onChange,
  groups,
  search,
  onSearch,
  loading,
  problem,
  connectGitLab = false,
  inline = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  value: SelectedRepo | null;
  onChange: (choice: RepoChoice) => void;
  groups: RepoGroup[];
  search: string;
  onSearch: (search: string) => void;
  loading: boolean;
  inline?: boolean;
  problem: string | null;
  connectGitLab?: boolean;
}) {
  const chose = useRef(false);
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
            ) : (
              "No repositories yet."
            )}
          </div>
        )}
        {groups.map((group) => (
          <CommandGroup key={group.heading} heading={group.heading}>
            {group.choices.map((choice) => {
              const checked = current === choice.key;
              return (
                <CommandItem
                  key={choice.key}
                  value={choice.key}
                  data-checked={checked}
                  aria-checked={checked}
                  disabled={disabled || (!checked && choice.blocked !== undefined)}
                  onSelect={() => {
                    chose.current = true;
                    onChange(choice);
                    if (!inline) onOpenChange(false);
                    onSearch("");
                  }}
                >
                  <ChoiceText repo={choice} note={choice.blocked ?? choice.description} />
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
        {problem && <p className="px-2 py-2 text-xs break-words text-destructive">{problem}</p>}
        {connectGitLab && <ConnectGitLabHint />}
      </CommandList>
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
          aria-label={value ? `Repository: ${repoLabel(value)}` : "Choose repository"}
          title={value?.slug}
          type="button"
          variant="outline"
          aria-expanded={open}
          className="h-auto min-h-8 min-w-0 shrink py-1 text-left font-normal"
        >
          <GitBranchIcon className="text-muted-foreground" />
          <span className="truncate">{value ? repoLabel(value) : "Choose repository"}</span>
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
