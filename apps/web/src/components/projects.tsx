import type { CatalogResponse, Project } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  LoaderIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useNavigate } from "react-router";
import { chatPickerContentClass } from "@/components/chat-repositories";
import { ProjectFields } from "@/components/project-fields";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { useProjects } from "@/hooks/use-projects";
import { useSaveProject } from "@/hooks/use-save-project";
import type { SelectedRepo } from "@/lib/drafts";
import { errorMessage, repoName } from "@/lib/format";
import {
  canSaveProject,
  choiceName,
  projectChoices,
  projectValues,
  repoLabel,
  searchProjects,
  targetFirst,
  type ProjectValues,
} from "@/lib/projects";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** Says that fields are out of sight below, up to `end`, and brings the next ones into view. */
function MoreBelow({ end }: { end: RefObject<HTMLElement | null> }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !end.current) return;
    const observer = new IntersectionObserver(
      (entries) => setHidden(!entries.at(-1)?.isIntersecting),
      { root: end.current.parentElement },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [end]);
  if (!hidden) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      className="mr-auto -ml-2.5 text-muted-foreground"
      onClick={() => {
        const fields = end.current?.parentElement;
        fields?.scrollBy({ top: fields.clientHeight * 0.75, behavior: "smooth" });
      }}
    >
      <ArrowDownIcon />
      More below
    </Button>
  );
}

/** Makes a project, or edits one. */
export function ProjectDialog({
  project,
  catalog,
  trigger,
  onClose,
  onSaved,
}: {
  /** The one to edit. Without it, this makes a new one. */
  project?: Project;
  catalog: CatalogResponse;
  /** Gets the focus back. */
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSaved?: (project: Project) => void;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const save = useSaveProject();
  const [values, setValues] = useState(() => projectValues(project, catalog));
  // Suggesting a setup saves first. Should the chat then fail to start, what follows is an edit.
  const [saved, setSaved] = useState(project);
  const submit = useMutation({
    mutationFn: () => save(values, saved),
    onSuccess: (project) => {
      onClose();
      onSaved?.(project);
    },
  });
  const suggest = useMutation({
    mutationFn: async () => {
      const project = await save(values, saved);
      setSaved(project);
      const [primary, ...contextRepos] = project.repositories;
      return client.createConversation({
        ...primary,
        ...(contextRepos.length > 0 && { contextRepos }),
        projectId: project.id,
        setupEnvironment: true,
        prompt: "Set up this project",
        requestId: crypto.randomUUID(),
      });
    },
    onSuccess: (task) => {
      applyTaskChange(cache, { kind: "upsert", task });
      onClose();
      void navigate("/c/" + task.id);
    },
  });
  function change(edit: Partial<ProjectValues>) {
    setValues((before) => {
      const next = { ...before, ...edit };
      const picked = next.choices.find((repo) => !before.choices.includes(repo));
      if (project || next.name.trim() || !picked) return next;
      return { ...next, name: repoName(picked.ref?.repo ?? picked.slug).slice(0, 80) };
    });
  }
  const end = useRef<HTMLDivElement>(null);
  const busy = submit.isPending || suggest.isPending;
  const ready = canSaveProject(values) && !busy;
  const error = submit.error ?? suggest.error;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="gap-0 p-0 sm:max-w-lg"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          if (!trigger.current) return;
          event.preventDefault();
          trigger.current.focus();
        }}
      >
        <DialogHeader className="border-b p-4 pr-10">
          <DialogTitle>{project ? "Edit project" : "New project"}</DialogTitle>
          <DialogDescription>
            {project
              ? "Changes to the repositories and project type apply to new chats only."
              : "Keep chats about the same work together. Only a name is required."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            // React sends this on to the message box the dialog was opened from.
            event.stopPropagation();
            suggest.reset();
            if (ready) submit.mutate();
          }}
        >
          <DialogBody className="m-0 block p-4">
            <div className="grid min-w-0 grid-cols-1 gap-4">
              <ProjectFields
                autoFocus
                values={values}
                onChange={change}
                catalog={catalog}
                disabled={busy}
              >
                {values.choices.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border px-3 py-2">
                    <p className="min-w-56 flex-1 text-muted-foreground">
                      Save it, then have a chat read the repositories and suggest a type and
                      instructions.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!ready}
                      onClick={() => {
                        submit.reset();
                        suggest.mutate();
                      }}
                    >
                      {suggest.isPending && <LoaderIcon className="animate-spin" />}
                      Suggest a setup
                    </Button>
                  </div>
                )}
              </ProjectFields>
            </div>
            <div ref={end} />
          </DialogBody>
          <div className="grid min-w-0 grid-cols-1 gap-3 border-t p-4">
            {error && (
              <p role="alert" className="max-h-24 overflow-y-auto wrap-anywhere text-destructive">
                {errorMessage(error)}
              </p>
            )}
            <DialogFooter className="flex-row justify-end">
              <MoreBelow end={end} />
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!ready}>
                {submit.isPending && <LoaderIcon className="animate-spin" />}
                {project ? "Save changes" : "Create project"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Manager = ReturnType<typeof useProjects>;
/** `choices` puts another of the project's repositories first. */
type Choose = (project: Project | undefined, choices?: SelectedRepo[]) => void;

const noProject = "No project";
const actions = { start: "action:start", create: "action:create", manage: "action:manage" };
const isProject = (value: string) => !value.startsWith("action:");

function ProjectOptions({
  isDefault,
  manager,
  catalog,
  choose,
  disabled,
  repositories,
  onCreate,
}: {
  isDefault: boolean;
  manager: Manager;
  catalog: CatalogResponse;
  choose: Choose;
  disabled: boolean;
  repositories: SelectedRepo[];
  onCreate: () => void;
}) {
  const [search, setSearch] = useState("");
  const [starting, setStarting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { list } = manager;
  const results = searchProjects(list.data, search);
  const showDefault = noProject.toLowerCase().includes(search.trim().toLowerCase());
  const showEmpty = !results.length && !(search.trim() && showDefault);
  return (
    <Command
      shouldFilter={false}
      loop
      isResult={isProject}
      label="Search projects"
      className="min-h-0 min-w-0 bg-transparent"
    >
      <CommandInput
        ref={input}
        aria-label="Search projects"
        placeholder="Search projects"
        value={search}
        onValueChange={setSearch}
      />
      {/* The projects scroll. The actions stay in view below them, in reach of the arrow keys. */}
      <CommandList className="flex max-h-none min-h-0 flex-col overflow-hidden *:flex *:min-h-0 *:flex-col">
        <div className="no-scrollbar max-h-72 min-h-0 overflow-x-hidden overflow-y-auto">
          <CommandGroup>
            {showDefault && (
              <CommandItem
                value="default"
                aria-label={noProject}
                aria-checked={isDefault}
                data-checked={isDefault}
                disabled={disabled}
                onSelect={() => {
                  if (!isDefault) choose(undefined);
                  manager.setPicking(false);
                }}
              >
                <span>{noProject}</span>
              </CommandItem>
            )}
            {!list.error &&
              !showEmpty &&
              results.map((project) => {
                const unavailable = projectChoices(project, catalog).some((entry) => !entry.slug);
                const checked = manager.selected?.id === project.id;
                return (
                  <CommandItem
                    key={project.id}
                    value={project.id}
                    aria-label={project.name}
                    aria-checked={checked}
                    data-checked={checked}
                    disabled={disabled || unavailable}
                    onSelect={() => {
                      if (!checked) choose(project);
                      manager.setPicking(false);
                    }}
                  >
                    <FolderIcon />
                    <span className="min-w-0 flex-1 truncate" title={project.name}>
                      {project.name}
                    </span>
                  </CommandItem>
                );
              })}
          </CommandGroup>
          {list.error ? (
            <div role="alert" className="flex items-center justify-between gap-2 p-2 text-xs">
              Could not load projects.
              <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            showEmpty && (
              <div role="status" className="py-6 text-center text-xs text-muted-foreground">
                {list.isPending
                  ? "Loading projects…"
                  : search.trim()
                    ? "No matching projects."
                    : "No projects yet."}
              </div>
            )
          )}
        </div>
        <CommandGroup className="shrink-0 border-t">
          {manager.selected && repositories.length > 1 && !manager.problem && (
            <DropdownMenu open={starting} onOpenChange={setStarting}>
              <DropdownMenuTrigger asChild>
                <CommandItem
                  value={actions.start}
                  disabled={disabled}
                  onSelect={() => setStarting(true)}
                >
                  <GitBranchIcon />
                  Start in {repoLabel(repositories[0]!)}
                </CommandItem>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-64 max-w-[calc(100vw-2rem)]"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  input.current?.focus();
                }}
              >
                <DropdownMenuLabel>Start in</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value="0"
                  onValueChange={(index) =>
                    choose(manager.selected, targetFirst(repositories, Number(index)))
                  }
                >
                  {repositories.map((repo, i) => (
                    <DropdownMenuRadioItem key={choiceName(repo)} value={String(i)}>
                      <span className="min-w-0 wrap-anywhere">{repoLabel(repo)}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  The assistant can move to the others and change them too.
                </p>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <CommandItem value={actions.create} onSelect={onCreate}>
            <PlusIcon />
            New project
          </CommandItem>
          <CommandItem
            value={actions.manage}
            onSelect={() => {
              manager.setPicking(false);
              void navigate("/projects");
            }}
          >
            <SettingsIcon />
            Manage projects
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export function ProjectPicker({
  trigger,
  manager,
  catalog,
  selection,
  repositories,
  choose,
  disabled,
}: {
  manager: Manager;
  /** Absent while it loads. The choices wait for it. */
  catalog: CatalogResponse | undefined;
  selection: string | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
  repositories: SelectedRepo[];
  choose: Choose;
  disabled: boolean;
}) {
  const isDefault = !selection && !repositories.length;
  // Only the selected project's name has to be looked up.
  const naming = manager.checking;
  const label = selection
    ? (manager.selected?.name ?? (naming ? "loading" : "Choose a project"))
    : repositories.length
      ? repositories.map(repoLabel).join(", ")
      : noProject;
  const openingDialog = useRef(false);
  return (
    <Popover open={manager.picking} onOpenChange={manager.setPicking}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          ref={trigger}
          className="min-w-0 max-w-full font-normal text-foreground hover:bg-foreground/5 aria-expanded:bg-foreground/5 dark:hover:bg-foreground/5 dark:aria-expanded:bg-foreground/5"
          aria-label={selection ? "Project, " + label : label}
          aria-busy={naming}
          title={naming ? undefined : label}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              manager.setPicking(true);
            }
          }}
        >
          <FolderIcon className="size-3.5" />
          {naming ? (
            <span className="h-2.5 w-20 bg-foreground/10 motion-safe:animate-pulse" />
          ) : (
            <span className="truncate">{label}</span>
          )}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      {catalog && (
        <PopoverContent
          align="start"
          collisionPadding={12}
          aria-label="Choose a project"
          className={chatPickerContentClass + " max-w-xs"}
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) event.preventDefault();
            openingDialog.current = false;
          }}
        >
          <ProjectOptions
            isDefault={isDefault}
            manager={manager}
            catalog={catalog}
            choose={choose}
            disabled={disabled}
            repositories={repositories}
            onCreate={() => {
              openingDialog.current = true;
              manager.setCreating(true);
            }}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
