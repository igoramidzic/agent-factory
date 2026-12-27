import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OctagonXIcon, PlayIcon, SquareIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { JobPlan, JobView } from "../../../server/job";
import type { IndexRun, IndexState, Listed, RepositoryRow, WorkingOn } from "@af/admin-api";
import { RepositoryLink } from "@/components/code";
import { CommandLine } from "@/components/command-line";
import { Fact, Facts } from "@/components/facts";
import { Paged } from "@/components/filters";
import { JobLog } from "@/components/job-log";
import { Loaded, LoadError } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago, Running } from "@/components/time";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { get, LIVE_MS, post, useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { count, errorMessage, formatDuration, formatNumber } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { FOLLOW_MS, JOB, useJob } from "@/lib/job";
import { to } from "@/lib/links";
import { RUN_WORDS } from "@/lib/words";
import { ResetDialog, ResetIcon } from "./reset-dialog";
import { StartDeployed, useStarting } from "./start-deployed";

export function RunsPage() {
  const client = useQueryClient();
  const { deployed, startsRuns } = useApp();
  const { data: job } = useJob();
  const starting = useStarting();
  const mine = job?.state === "running" || job?.state === "stopping";
  const state = useQuery({
    queryKey: ["/index", {}],
    queryFn: ({ signal }) => get<IndexState | null>("/index", {}, signal),
    refetchInterval: ({ state: { data } }) =>
      mine || starting || data?.running ? FOLLOW_MS : LIVE_MS,
  });
  // Who saw the run go on wants to see how it ended. Later the log is one click away.
  const [followed, setFollowed] = useState(false);
  if (mine && !followed) setFollowed(true);
  const endedAt = job?.endedAt;
  useEffect(() => {
    // Whatever the pages know of the index is of before.
    if (endedAt)
      void client.invalidateQueries({ predicate: ({ queryKey: [path] }) => path !== JOB[0] });
  }, [client, endedAt]);
  return (
    <Page title="Runs">
      <PageHeader
        title="Runs"
        description={`A run lists the repositories on the code hosts and reads those that have changed. The job does this on its own schedule${deployed && !startsRuns ? "." : ", and you can start a run here."}`}
      />
      <Loaded query={state}>
        {(index) => {
          // This answer can be older than the end of the run.
          const over = !mine && !!job?.run && index?.running?.id === job.run;
          const run = over ? null : (index?.running ?? null);
          return (
            <>
              {!!index?.repositories && <Numbers index={index} />}
              {run || mine ? (
                <InProgress run={run} working={index?.workingOn ?? []} job={job} />
              ) : (
                <>
                  {!!job?.endedAt && <Ended job={job} followed={followed} />}
                  {!deployed && <StartRun read={index?.read ?? 0} />}
                  {startsRuns && <StartDeployed starting={starting} read={index?.read ?? 0} />}
                </>
              )}
              {index && <CouldNotRead failing={index.failing} />}
              {(index?.last || index?.running) && <History running={run} />}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

function Numbers({ index }: { index: Json<IndexState> }) {
  const { asOf, repositories, read, waiting, failing, files, running } = index;
  return (
    <Stats>
      <Stat
        label="Up to date as of"
        value={<Ago at={asOf} />}
        hint="What was pushed later is not in it"
      />
      <Stat
        label="Repositories"
        value={formatNumber(read)}
        hint={
          read === repositories
            ? `with ${formatNumber(files)} files`
            : `of ${formatNumber(repositories)} on the code hosts`
        }
        to={to.repositories()}
      />
      <Stat
        label="Waiting"
        value={formatNumber(waiting)}
        hint={
          !waiting
            ? "Nothing has changed"
            : running
              ? "This run reads them"
              : "The next run reads them"
        }
        to={waiting ? to.repositories({ state: "waiting" }) : undefined}
      />
      <Stat
        label="Could not be read"
        value={formatNumber(failing)}
        hint={failing ? "See why below" : "All could be read"}
        to={failing ? to.repositories({ state: "failed" }) : undefined}
      />
    </Stats>
  );
}

/** A run that goes on right now, wherever it was started. */
function InProgress({
  run,
  working,
  job,
}: {
  run: Json<IndexRun> | null;
  working: Json<WorkingOn>[];
  job: Json<JobView> | undefined;
}) {
  const client = useQueryClient();
  const { deployed } = useApp();
  const mine = job?.state === "running" || job?.state === "stopping";
  const stop = useMutation({
    mutationFn: () => post<JobView>("/index/job/stop"),
    onSettled: () => client.invalidateQueries({ queryKey: JOB }),
  });
  const stopping = job?.state === "stopping";
  const { listed = 0, read = 0, failed = 0, waiting = 0 } = run ?? {};
  const all = read + failed + waiting;
  const reading = read + failed > 0 || working.length > 0;
  const summing = !waiting && working.some(({ doing }) => doing === "summary");
  const since = run?.startedAt ?? job?.startedAt;
  return (
    <Section
      title="A run is in progress"
      description={
        mine
          ? "It was started here. Closing this page does not stop it, and ending the admin app does."
          : deployed
            ? "The job runs by itself. Closing this page does not stop it."
            : "It was started elsewhere, so it can only be stopped there."
      }
      actions={
        mine && (
          <Button
            variant="outline"
            disabled={stopping || stop.isPending}
            onClick={() => stop.mutate()}
          >
            <SquareIcon />
            {stopping ? "Stopping…" : "Stop the run"}
          </Button>
        )
      }
    >
      <Panel className="grid gap-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <State word={RUN_WORDS.running}>
            {!run
              ? job?.run
                ? "Ending"
                : "Starting"
              : !reading
                ? `Listing the repositories${listed ? `, ${formatNumber(listed)} so far` : ""}`
                : summing
                  ? "Summing up what it read"
                  : !all
                    ? "Reading the first repositories"
                    : `${formatNumber(read)} of ${count(all, "repository", "repositories")} read`}
          </State>
          {since && (
            <span className="text-muted-foreground">
              for <Running since={since} />
            </span>
          )}
        </div>
        <div
          role="progressbar"
          aria-label="Repositories read"
          aria-valuemin={0}
          aria-valuemax={all || undefined}
          aria-valuenow={all ? read + failed : undefined}
          className="h-1.5 bg-muted"
        >
          <div
            className="h-full bg-foreground transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${all ? ((read + failed) / all) * 100 : 0}%` }}
          />
        </div>
        {/* The first run of a newer job reads everything. The index shows that once one is read. */}
        {run && reading && all > 0 && (
          <p className="text-muted-foreground">
            The code hosts list {count(listed, "repository", "repositories")}.{" "}
            {all === listed
              ? "This run reads all of them. "
              : `This run reads ${formatNumber(all)}: what is new or has changed, and what an earlier run left or an older version of the job read. `}
            {failed > 0 && `${formatNumber(failed)} could not be read. `}
            {run.removed > 0 &&
              `${formatNumber(run.removed)} ${run.removed === 1 ? "was" : "were"} removed from the index.`}
          </p>
        )}
        {working.length > 0 && (
          <div className="grid gap-2 border-t pt-3">
            <h3 className="text-muted-foreground">Right now</h3>
            <ul className="grid gap-1.5">
              {working.map(({ repository, doing, since }) => (
                <li key={repository.id} className="flex items-start justify-between gap-4">
                  <RepositoryLink repository={repository} />
                  <span className="shrink-0 text-muted-foreground">
                    {doing === "reading" ? "reading" : "summing up"}
                    {since && (
                      <>
                        {" "}
                        for <Running since={since} />
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>
      {mine && <JobLog lines={job.lines} live />}
    </Section>
  );
}

/** The last run that was started here, once it is over. */
function Ended({ job, followed }: { job: Json<JobView>; followed: boolean }) {
  const { exitCode, stopped, startedAt, endedAt, lines } = job;
  const [open, setOpen] = useState(followed);
  const took = formatDuration(Date.parse(endedAt ?? "") - Date.parse(startedAt ?? ""));
  return (
    <Section
      title="The run that you started here"
      description={
        <>
          {stopped
            ? `It was stopped after ${took}. What it had read is kept, and the next run goes on.`
            : exitCode === 0
              ? `It did all that it had to do in ${took}.`
              : exitCode === null
                ? `It was cut off after ${took}.`
                : `Not everything could be done. It took ${took}, and the log says why.`}{" "}
          That was <Ago at={endedAt} />.
        </>
      }
      actions={
        <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide its log" : "Show its log"}
        </Button>
      }
    >
      {open && <JobLog lines={lines} live={false} />}
    </Section>
  );
}

const EXAMPLE = `AF_CODEBASE_INDEX_GITHUB=your-owner
AF_CODEBASE_INDEX_GITLAB=your-group,!your-group/archive
AF_CODEBASE_INDEX_GITLAB_TOKEN=a token that may read them`;

/** What a run would read, and what it would take out of the index, before it starts. */
function StartRun({ read }: { read: number }) {
  const client = useQueryClient();
  const { database, schemas } = useApp();
  const plan = useApi<JobPlan>("/index/job/plan", {}, { every: 15_000 });
  const [asking, setAsking] = useState<"remove" | "reset" | null>(null);
  const start = useMutation({
    mutationFn: (reset: boolean) => post<JobView>("/index/job", { dropping, reset }),
    onSuccess: (view) => {
      setAsking(null);
      client.setQueryData(JOB, view);
    },
    // The settings may have changed, or somebody else was faster.
    onError: () => void plan.refetch(),
    onSettled: () => client.invalidateQueries({ queryKey: ["/index", {}] }),
  });
  const { data } = plan;
  const ready = data && !data.problem;
  const dropping = data?.dropped.count ?? 0;
  const them = dropping === 1 ? "it" : "them";
  return (
    <Section
      title="Start a run"
      description="A run does what the settings in .env say. This is what they say now."
      actions={
        <div className="flex flex-wrap gap-2">
          {read > 0 && (
            <Button
              variant="outline"
              disabled={!ready || start.isPending}
              onClick={() => {
                start.reset();
                setAsking("reset");
              }}
            >
              <ResetIcon />
              Reset the index
            </Button>
          )}
          <Button
            disabled={!ready || start.isPending}
            onClick={() => (dropping ? setAsking("remove") : start.mutate(false))}
          >
            <PlayIcon />
            {start.isPending ? "Starting…" : "Start a run"}
          </Button>
        </div>
      }
    >
      {plan.error && !data ? (
        <LoadError error={plan.error} retry={plan.refetch} />
      ) : (
        data && (
          <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
            {start.error && (
              <p role="alert" className="text-destructive">
                {errorMessage(start.error)}
              </p>
            )}
            {data.problem === "nothing" && (
              <>
                <p className="max-w-3xl">
                  The settings name no repositories, so there is nothing to read. Name GitHub owners
                  or GitLab groups in <Code>.env</Code>, such as these, and come back. The settings
                  are read afresh for each run.
                </p>
                <CommandLine label="Copy the lines">{EXAMPLE}</CommandLine>
              </>
            )}
            {data.problem === "token" && (
              <p className="max-w-3xl">
                The settings name GitLab groups and no token to read them with. Set{" "}
                <Code>AF_CODEBASE_INDEX_GITLAB_TOKEN</Code> in <Code>.env</Code>. It needs the
                scopes <Code>read_api</Code> and <Code>read_repository</Code>, and the Reporter role
                in the groups.
              </p>
            )}
            {data.problem === "invalid" && (
              <p className="max-w-3xl">
                One of the settings cannot be read. {data.said} Correct it in <Code>.env</Code>.
              </p>
            )}
            {data.problem !== "nothing" && data.problem !== "invalid" && (
              <Facts>
                {!!data.github.names.length && (
                  <Fact label="From GitHub">
                    <Names scopes={data.github} />
                  </Fact>
                )}
                {!!data.gitlab.names.length && (
                  <Fact label="From GitLab">
                    <Names scopes={data.gitlab} />
                  </Fact>
                )}
                <Fact label="What it reads">
                  <Reads plan={data} />
                </Fact>
                <Fact label="Summaries">
                  {data.model ? (
                    <>
                      Written by <Code>{data.model}</Code>, which costs tokens
                    </>
                  ) : (
                    "None, so no model is called"
                  )}
                </Fact>
                <Fact label="At the same time">
                  {count(data.atOnce, "repository", "repositories")}
                </Fact>
                <Fact label="Into the database">
                  {database.name} on {database.host}
                  <span className="block text-muted-foreground">schema {schemas.index}</span>
                </Fact>
              </Facts>
            )}
            {dropping > 0 && (
              <div className="flex gap-3 border-l-2 border-warning pl-3">
                <TriangleAlertIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-warning"
                />
                <p className="max-w-3xl">
                  <Dropped plan={data} /> The index keeps only what the settings name. If that is
                  not what you want, name them in <Code>.env</Code> as well.
                </p>
              </div>
            )}
          </Panel>
        )
      )}
      <ResetDialog
        open={asking === "reset" && !!data}
        onOpenChange={(open) => setAsking(open ? "reset" : null)}
        read={read}
        pending={start.isPending}
        error={start.error}
        onReset={() => start.mutate(true)}
      >
        {data && dropping > 0 && <Dropped plan={data} />}
      </ResetDialog>
      <Dialog
        open={asking === "remove" && !!data}
        onOpenChange={(open) => setAsking(open ? "remove" : null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Remove {count(dropping, "repository", "repositories")} from the index?
            </DialogTitle>
            <DialogDescription>
              {data && <Dropped plan={data} />} Chats no longer find {them} then. Another run with
              other settings can read {them} again.
            </DialogDescription>
          </DialogHeader>
          {start.error && (
            <p role="alert" className="text-destructive">
              {errorMessage(start.error)}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={start.isPending}
              onClick={() => start.mutate(false)}
            >
              Start and remove {them}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

const Code = ({ children }: { children: ReactNode }) => (
  <code className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{children}</code>
);

const Names = ({
  scopes: { names, except },
}: {
  scopes: { names: string[]; except: string[] };
}) => (
  <>
    {names.join(", ")}
    {!!except.length && (
      <span className="block text-muted-foreground">without {except.join(", ")}</span>
    )}
  </>
);

/** A run that reads everything takes far longer than one that reads what changed. */
function Reads({ plan: { kept } }: { plan: Json<JobPlan> }) {
  const { count: all, older } = kept;
  if (all && !older) return "What is new or has changed";
  return (
    <>
      {!all
        ? "All of them"
        : older === all
          ? "All of them again"
          : `What is new or has changed, and ${count(older, "other")} again`}
      <span className="block text-muted-foreground">
        {all
          ? "An older version of the job read them, and this one finds more"
          : "The index has none of them yet"}
      </span>
    </>
  );
}

function Dropped({ plan: { dropped } }: { plan: Json<JobPlan> }) {
  const { count: all, first } = dropped;
  const rest = all - first.length;
  return (
    <>
      The index has {count(all, "repository", "repositories")} that the settings do not name, and a
      run removes {all === 1 ? "it" : "them"}: {first.join(", ")}
      {rest > 0 && ` and ${count(rest, "other")}`}.
    </>
  );
}

function CouldNotRead({ failing }: { failing: number }) {
  const query = useApi<Listed<RepositoryRow>>(
    "/index/repositories",
    { state: "failed", sort: "name" },
    { enabled: failing > 0, every: 30_000 },
  );
  if (!failing) return null;
  const most = 10;
  return (
    <Section
      title="Could not be read"
      description="Each run tries them again. What was read of them before still answers."
    >
      <Loaded query={query}>
        {({ total, rows }) => (
          <Panel>
            <ul className="divide-y">
              {rows.slice(0, most).map((row) => (
                <li key={row.id} className="grid gap-0.5 px-4 py-2.5">
                  <RepositoryLink repository={row} />
                  <span className="pl-6 [overflow-wrap:anywhere] text-muted-foreground">
                    {row.failure}
                  </span>
                </li>
              ))}
            </ul>
            {total > most && (
              <div className="border-t px-4 py-2.5">
                <Link
                  to={to.repositories({ state: "failed" })}
                  className="underline underline-offset-4"
                >
                  Show all {formatNumber(total)}
                </Link>
              </div>
            )}
          </Panel>
        )}
      </Loaded>
    </Section>
  );
}

function History({ running }: { running: Json<IndexRun> | null }) {
  const filters = useFilters();
  const query = useApi<Listed<IndexRun>>(
    "/index/runs",
    { skip: filters.skip },
    { every: filters.page === 1 ? LIVE_MS : false },
  );
  return (
    <Section title="All runs">
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            shown={rows.length}
            none={<Nothing>There are no older runs.</Nothing>}
          >
            <Table>
              <Head>
                <Row>
                  <Column>Started</Column>
                  <Column>How it went</Column>
                  <Column className={`${NUMBER} max-md:hidden`}>Took</Column>
                  <Column className={NUMBER}>Read</Column>
                  <Column className={`${NUMBER} max-lg:hidden`}>Listed</Column>
                  <Column className={`${NUMBER} max-md:hidden`}>Failed</Column>
                  <Column className={`${NUMBER} max-lg:hidden`}>Removed</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => {
                  // The list is a little behind what is known of the run in progress.
                  const run = row.id === running?.id ? running : row;
                  return (
                    <Row key={run.id}>
                      <Cell>
                        <Ago at={run.startedAt} />
                      </Cell>
                      <Cell className="min-w-40">
                        <State word={RUN_WORDS[run.outcome]} />
                        {run.problem && run.outcome !== "stopped" && (
                          <p className="max-w-xl [overflow-wrap:anywhere] text-muted-foreground">
                            {run.problem}
                          </p>
                        )}
                      </Cell>
                      <Cell className={`${NUMBER} whitespace-nowrap max-md:hidden`}>
                        <Took run={run} />
                      </Cell>
                      <Cell className={NUMBER}>{formatNumber(run.read)}</Cell>
                      <Cell className={`${NUMBER} max-lg:hidden`}>{formatNumber(run.listed)}</Cell>
                      <Cell className={`${NUMBER} max-md:hidden`}>
                        {run.failed > 0 && (
                          <OctagonXIcon
                            aria-hidden="true"
                            className="mr-1 inline size-3.5 text-negative"
                          />
                        )}
                        {formatNumber(run.failed)}
                      </Cell>
                      <Cell className={`${NUMBER} max-lg:hidden`}>{formatNumber(run.removed)}</Cell>
                    </Row>
                  );
                })}
              </Body>
            </Table>
          </Paged>
        )}
      </Loaded>
    </Section>
  );
}

function Took({ run }: { run: Json<IndexRun> }) {
  if (run.outcome === "running") return <Running since={run.startedAt} />;
  const until = Date.parse(run.finishedAt ?? run.seenAt) - Date.parse(run.startedAt);
  // Nobody saw a run that was cut off end.
  return (run.finishedAt ? "" : "about ") + formatDuration(until);
}
