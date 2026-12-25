import type { CatalogResponse, Project } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownUpIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderIcon,
  FoldersIcon,
  GitBranchIcon,
  LoaderIcon,
  LockIcon,
  MessagesSquareIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SquarePenIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useRef, useState, type RefObject } from "react";
import { Link, useNavigate } from "react-router";
import { ChatMark } from "@/components/chat-mark";
import { Page, PageHeader } from "@/components/layout/page";
import { ProjectDialog } from "@/components/projects";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useNow } from "@/hooks/use-now";
import { projectsKey, useProjectList } from "@/hooks/use-projects";
import { useAllTasks } from "@/hooks/use-tasks";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { errorMessage, formatAge } from "@/lib/format";
import { projectChoices, projectsAvailable, repoRefLabel, searchProjects } from "@/lib/projects";
import { useSession } from "@/lib/session";
import { lastActivity, sidebarChats, type ChatState } from "@/lib/sidebar";
import { pageRows } from "@/lib/task-updates";

function DeleteProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: () => client.deleteProject(project.id, project.version),
    onSuccess: () => {
      const queryKey = projectsKey(user.id);
      cache.setQueryData<Project[]>(queryKey, (prev = []) =>
        prev.filter((entry) => entry.id !== project.id),
      );
      void cache.invalidateQueries({ queryKey });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!remove.isPending}>
        <DialogHeader className="pr-6">
          <DialogTitle>Delete project?</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            This deletes <strong>{project.name}</strong> and its instructions. Its chats stay, under
            Other chats.
          </DialogDescription>
        </DialogHeader>
        {remove.error && (
          <p role="alert" className="text-sm wrap-anywhere text-destructive">
            {errorMessage(remove.error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending && <LoaderIcon className="animate-spin" />}
            Delete project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A project. Its name leads to a new chat in it. */
function ProjectCard({
  project,
  catalog,
  active,
  now,
}: {
  project: Project;
  catalog: CatalogResponse;
  /** When its latest chat last changed, if it has one. */
  active: string | undefined;
  now: number;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const close = () => setDialog(null);
  const newChat = { to: "/", state: { newChatProject: project.id } };
  const startable = projectChoices(project, catalog).every((repo) => repo.slug);
  const repositories = project.repositories.map(repoRefLabel).join(", ") || "No repositories";
  return (
    <li className="relative flex min-w-0 items-center gap-3 border bg-card p-4 has-[a:hover]:bg-muted/50">
      <span className="flex size-9 shrink-0 items-center justify-center bg-muted text-muted-foreground">
        <FolderIcon aria-hidden="true" className="size-4" />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        {startable ? (
          // The link covers the card, under its menu.
          <Link
            {...newChat}
            title={project.name}
            className="truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
          >
            {project.name}
          </Link>
        ) : (
          <span title={project.name} className="truncate font-medium">
            {project.name}
          </span>
        )}
        {startable ? (
          <span className="flex min-w-0 gap-1.5 text-xs text-muted-foreground">
            <span title={repositories} className="truncate">
              {repositories}
            </span>
            {active && <span className="shrink-0">· {formatAge(active, now)}</span>}
          </span>
        ) : (
          <span className="text-xs text-destructive">
            A repository is unavailable. Edit the project to remove it.
          </span>
        )}
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon-sm"
            className="relative shrink-0 text-muted-foreground"
            title="Project options"
            aria-label={project.name + " options"}
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          {startable && (
            <DropdownMenuItem asChild>
              <Link {...newChat}>
                <SquarePenIcon />
                New chat
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setDialog("edit")}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "edit" && (
        <ProjectDialog project={project} catalog={catalog} trigger={trigger} onClose={close} />
      )}
      {dialog === "delete" && <DeleteProject project={project} onClose={close} />}
    </li>
  );
}

const POINTS: readonly (readonly [LucideIcon, string])[] = [
  [MessagesSquareIcon, "Start as many chats as you like, one for each task"],
  [FileTextIcon, "Every chat follows its instructions, even after you edit them"],
  [GitBranchIcon, "New chats start with its repositories already picked"],
  [LockIcon, "Your projects are private to you"],
];

const EXAMPLES: readonly (readonly [title: string, status: string, state: ChatState])[] = [
  ["Rebuild the home page", "Working", "working"],
  ["Why is search slow?", "New result", "new-result"],
  ["Plan the new menu", "Done", "done"],
];

/** One project and the separate chats that start from it. Only a picture. */
function Picture() {
  return (
    <div
      aria-hidden="true"
      className="min-w-0 border bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))] p-5 text-xs select-none sm:p-8"
    >
      <div className="grid grid-cols-1 gap-3 border bg-card p-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          <FolderIcon className="size-4 text-muted-foreground" />
          Website redesign
        </p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">Instructions</dt>
          <dd>Run the tests first</dd>
          <dt className="text-muted-foreground">Repositories</dt>
          <dd>website, api</dd>
        </dl>
      </div>
      <ul className="ml-5">
        {EXAMPLES.map(([title, status, state]) => (
          <li
            key={title}
            // A line runs down from the project, with a branch to each chat.
            className="relative pt-3 pl-5 before:absolute before:top-0 before:left-0 before:h-[calc(50%+0.375rem)] before:w-5 before:border-b before:border-l before:border-border not-last:after:absolute not-last:after:inset-y-0 not-last:after:left-0 not-last:after:border-l not-last:after:border-border"
          >
            <div className="flex items-center gap-2 border bg-card px-3 py-2.5">
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <span className="shrink-0 text-muted-foreground">{status}</span>
              <ChatMark state={state} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What projects are for, until there is one to list. */
function AboutProjects({
  trigger,
  onCreate,
}: {
  trigger: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
}) {
  return (
    <div className="@container">
      <div className="grid min-w-0 grid-cols-1 items-center gap-10 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] @3xl:py-12">
        <div className="grid min-w-0 grid-cols-1 justify-items-start gap-5">
          <span className="flex size-9 items-center justify-center bg-muted">
            <FoldersIcon aria-hidden="true" className="size-4.5" />
          </span>
          <div className="grid gap-1.5">
            <h2 className="text-lg font-semibold tracking-tight text-balance">
              Keep chats about the same work together
            </h2>
            <p className="max-w-prose text-pretty text-muted-foreground">
              Set a project up once, and each new chat in it already knows what you are working on
              and how you want it done.
            </p>
          </div>
          <ul className="grid gap-3">
            {POINTS.map(([Icon, text]) => (
              <li key={text} className="flex items-start gap-3">
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                {text}
              </li>
            ))}
          </ul>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button ref={trigger} type="button" aria-haspopup="dialog" onClick={onCreate}>
              <PlusIcon />
              New project
            </Button>
            <span className="text-xs text-muted-foreground">All it needs is a name.</span>
          </div>
        </div>
        <Picture />
      </div>
    </div>
  );
}

const SORTS = { updated: "Last updated", name: "Name" } as const;
type Sort = keyof typeof SORTS;

/** Every project, to start a chat in, search, edit and delete. Without any, what they are for. */
export function ProjectsPage() {
  const catalog = useWorkspaceCatalog(true);
  const supported = projectsAvailable(catalog.data);
  const list = useProjectList(supported);
  const tasks = useAllTasks().data;
  const now = useNow(60_000);
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("updated");
  const [creating, setCreating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // In the sidebar's order: the project with the latest chat first.
  const groups = useMemo(
    () => list.data && sidebarChats(tasks?.pages.flatMap(pageRows) ?? [], list.data).projects,
    [tasks, list.data],
  );
  if (catalog.isPending || (supported && list.isPending)) return null;

  const failed = catalog.error ? catalog : list.error && !list.data ? list : undefined;
  const found = new Set(searchProjects(list.data, search).map((project) => project.id));
  const shown = (groups ?? []).flatMap(({ project, tasks: [latest] }) =>
    project && found.has(project.id) ? [{ project, active: latest && lastActivity(latest) }] : [],
  );
  if (sort === "name") shown.sort((a, b) => a.project.name.localeCompare(b.project.name));
  const create = () => setCreating(true);
  return (
    <Page className="grid-cols-1 gap-8 text-sm md:py-14">
      <PageHeader
        title="Projects"
        actions={
          !!list.data?.length && (
            <>
              <div className="relative min-w-0 max-sm:flex-1">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label="Search projects"
                  placeholder="Search"
                  className="pl-8"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Sort projects"
                    title="Sort projects"
                  >
                    <ArrowDownUpIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuRadioGroup
                    value={sort}
                    onValueChange={(value) => setSort(value === "name" ? "name" : "updated")}
                  >
                    {Object.entries(SORTS).map(([value, label]) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button ref={trigger} type="button" aria-haspopup="dialog" onClick={create}>
                <PlusIcon />
                New project
              </Button>
            </>
          )
        }
      />
      {failed ? (
        <div className="grid justify-items-start gap-3">
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(failed.error)}</AlertDescription>
          </Alert>
          <Button variant="outline" type="button" onClick={() => void failed.refetch()}>
            Try again
          </Button>
        </div>
      ) : !supported ? (
        <p className="text-muted-foreground">Projects are unavailable here.</p>
      ) : !list.data?.length ? (
        <AboutProjects trigger={trigger} onCreate={create} />
      ) : shown.length ? (
        <ul aria-label="Projects" className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
          {shown.map(({ project, active }) => (
            <ProjectCard
              key={project.id}
              project={project}
              catalog={catalog.data!}
              active={active}
              now={now}
            />
          ))}
        </ul>
      ) : (
        <p role="status" className="text-muted-foreground">
          No matching projects.
        </p>
      )}
      {creating && catalog.data && (
        <ProjectDialog
          catalog={catalog.data}
          trigger={trigger}
          onClose={() => setCreating(false)}
          onSaved={({ id }) => void navigate("/", { state: { newChatProject: id } })}
        />
      )}
    </Page>
  );
}
