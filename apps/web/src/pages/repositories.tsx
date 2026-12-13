import type { GitLabProjectDto, GitLabStatusResponse } from "@af/core/api-contract";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  FolderGit2Icon,
  LoaderIcon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Page, PageHeader } from "@/components/layout/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { gitlabUnavailable, useGitLab, useSetGitLabRepo } from "@/hooks/use-gitlab";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What the factory found when it tried the token: each step, and whether it held. */
function Connection({ status }: { status: GitLabStatusResponse }) {
  // A fine-grained token can work without being allowed to say whose it is.
  const accepted = status.account !== null || (status.hasToken && status.problem === null);
  const steps: { ok: boolean; label: string; detail: string }[] = [
    {
      ok: status.hasToken,
      label: "Token",
      detail: status.hasToken ? "GITLAB_TOKEN is set in .env" : "GITLAB_TOKEN is not set in .env",
    },
    {
      ok: accepted,
      label: "Sign-in",
      detail: status.account
        ? `${status.url} accepts it as ${status.account.name} (@${status.account.login})`
        : accepted
          ? `${status.url} accepts it`
          : status.hasToken
            ? status.problem?.includes("could not reach")
              ? `Could not reach ${status.url}`
              : `${status.url} did not accept it`
            : `Not tried: ${status.url}`,
    },
    {
      ok: status.token ? status.token.scopes.includes("api") : accepted,
      label: "Scopes",
      detail: status.token
        ? `${status.token.scopes.join(", ") || "none"}${status.token.expiresAt ? `, expires ${status.token.expiresAt}` : ", no expiry"}`
        : accepted
          ? "Not listed for this token; a missing permission shows as an error when it is needed"
          : "Not known",
    },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>GitLab connection</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <ul className="grid gap-2">
          {steps.map((step) => (
            <li key={step.label} className="flex items-start gap-2 text-xs">
              {step.ok ? (
                <CircleCheckIcon className="mt-px size-3.5 shrink-0 text-positive" />
              ) : (
                <CircleAlertIcon className="mt-px size-3.5 shrink-0 text-destructive" />
              )}
              <span className="w-16 shrink-0 font-medium">{step.label}</span>
              <span className="min-w-0 break-words text-muted-foreground">{step.detail}</span>
            </li>
          ))}
        </ul>
        {status.problem && (
          <Alert variant="destructive">
            <AlertTitle>The connection does not work</AlertTitle>
            <AlertDescription className="break-words">{status.problem}</AlertDescription>
          </Alert>
        )}
        {status.warnings.map((warning) => (
          <Alert key={warning}>
            <TriangleAlertIcon />
            <AlertDescription className="break-words">{warning}</AlertDescription>
          </Alert>
        ))}
      </CardContent>
    </Card>
  );
}

/** Why a project cannot be added, or null when it can. */
function blocked(project: GitLabProjectDto): string | null {
  if (project.archived) return "Archived";
  if (!project.defaultBranch) return "Empty: no branch yet";
  return null;
}

/**
 * What to know before adding it. The role is what GitLab reports, and GitLab is the
 * one that decides at the push, so a low role is said and not enforced here.
 */
function caution(project: GitLabProjectDto): string | null {
  return project.canPush || project.archived
    ? null
    : `GitLab reports your role as ${project.role}: it will refuse the push unless you have developer access`;
}

function Projects({ status, searching }: { status: GitLabStatusResponse; searching: boolean }) {
  const set = useSetGitLabRepo();
  const change = (project: GitLabProjectDto, added: boolean) =>
    set.mutate(
      { slug: project.slug, added },
      {
        onSuccess: () => toast.success(added ? `Added ${project.slug}` : `Removed ${project.slug}`),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );

  if (status.projects.length === 0) {
    return (
      <CardContent className="py-4">
        <Empty className="border py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderGit2Icon />
            </EmptyMedia>
            <EmptyTitle>{searching ? "No project matches" : "No projects"}</EmptyTitle>
            <EmptyDescription>
              {searching
                ? "The search covers projects you are a member of, by name and by group."
                : "GitLab lists no project this token's account is a member of."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </CardContent>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Project</TableHead>
          <TableHead className="hidden sm:table-cell">Role</TableHead>
          <TableHead className="hidden md:table-cell">Default branch</TableHead>
          <TableHead className="w-0" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {status.projects.map((project) => {
          const reason = blocked(project);
          const note = reason ?? caution(project);
          const busy = set.isPending && set.variables.slug === project.slug;
          return (
            <TableRow key={project.slug}>
              <TableCell className="max-w-80">
                <div className="grid min-w-0 gap-0.5">
                  <a
                    href={project.url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate font-mono text-xs hover:underline"
                  >
                    {project.slug}
                  </a>
                  {(note ?? project.description) && (
                    <span
                      className={cn(
                        "truncate text-[0.6875rem]",
                        note ? "text-warning" : "text-muted-foreground",
                      )}
                      title={note ?? undefined}
                    >
                      {note ?? project.description}
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                {project.role}
              </TableCell>
              <TableCell className="hidden font-mono text-xs text-muted-foreground md:table-cell">
                {project.defaultBranch ?? "–"}
              </TableCell>
              <TableCell className="text-right">
                {project.state === "catalog" ? (
                  <span className="text-xs whitespace-nowrap text-muted-foreground">
                    In the catalog file
                  </span>
                ) : project.state === "added" ? (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => change(project, false)}
                  >
                    <MinusIcon data-icon="inline-start" /> Remove
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    disabled={busy || reason !== null}
                    onClick={() => change(project, true)}
                  >
                    <PlusIcon data-icon="inline-start" /> Add
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** The repositories a task can be given, listed with where each one comes from. */
function InUse({ status }: { status: GitLabStatusResponse }) {
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b py-4">
        <CardTitle>In the New task list now</CardTitle>
      </CardHeader>
      {status.repos.length === 0 ? (
        <CardContent className="py-4 text-xs text-muted-foreground">
          Nothing yet. Add a project below.
        </CardContent>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Repository</TableHead>
              <TableHead>Points at</TableHead>
              <TableHead className="hidden sm:table-cell">Through</TableHead>
              <TableHead>Comes from</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {status.repos.map((repo) => (
              <TableRow key={repo.ref}>
                <TableCell className="font-mono text-xs">{repo.ref}</TableCell>
                <TableCell className="max-w-64">
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {repo.slug}
                  </span>
                </TableCell>
                <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                  {repo.provider}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {repo.source === "added"
                    ? "Added here"
                    : (status.catalogPath ?? "The catalog file")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** A local factory's repositories: the GitLab connection, what it reaches, what is in use. */
export function RepositoriesPage() {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const query = useGitLab(search);
  const status = query.data;

  return (
    <Page>
      <PageHeader
        title="Repositories"
        description="Which repositories tasks can work on, and what the GitLab token can reach."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? (
              <LoaderIcon data-icon="inline-start" className="animate-spin" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            Check again
          </Button>
        }
      />

      {query.error && (
        <Alert variant="destructive">
          <AlertDescription>
            {gitlabUnavailable(query.error)
              ? "This factory has sign-in, so its repositories are managed by its operator, not here."
              : errorMessage(query.error)}
          </AlertDescription>
        </Alert>
      )}

      {query.isPending ? (
        <Card>
          <CardContent className="grid gap-2">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </CardContent>
        </Card>
      ) : status ? (
        <>
          <Connection status={status} />
          <InUse status={status} />
          {(status.account ?? status.problem === null) && (
            <Card className="gap-0 py-0">
              <CardHeader className="gap-3 border-b py-4">
                <CardTitle>Projects on GitLab you are a member of</CardTitle>
                <Input
                  type="search"
                  aria-label="Search projects"
                  placeholder="Search by project or group"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </CardHeader>
              <Projects status={status} searching={search !== ""} />
            </Card>
          )}
        </>
      ) : null}
    </Page>
  );
}
