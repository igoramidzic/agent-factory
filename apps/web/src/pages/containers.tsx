import type { RunnerDto, RunnersResponse } from "@af/core/api-contract";
import { ContainerIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { Page, PageHeader } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { EndedRunners, RunnerSummary, RunnerTable } from "@/components/runner-list";
import { SandboxList } from "@/components/sandbox-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { useNow } from "@/hooks/use-now";
import { isUp, runnersUnavailable, useRunnerHistory, useRunners } from "@/hooks/use-runners";
import { containersUnavailable, useSandboxes } from "@/hooks/use-sandboxes";
import { errorMessage, formatDay } from "@/lib/format";

/** Deployed with a machine per task: the machines. Otherwise: the containers on this one. */
export function ContainersPage() {
  const runners = useRunners();
  if (runners.data) return <Runners data={runners.data} error={runners.error} />;
  if (runners.isPending) return null;
  if (runnersUnavailable(runners.error)) return <Sandboxes />;
  return (
    <Page>
      <PageHeader title="Containers" />
      <Alert variant="destructive">
        <AlertDescription>{errorMessage(runners.error)}</AlertDescription>
      </Alert>
    </Page>
  );
}

function Runners({ data, error }: { data: RunnersResponse; error: Error | null }) {
  const now = useNow();
  const up = data.runners.filter(isUp);
  return (
    <Page>
      <PageHeader
        title="Containers"
        description={`Each task gets a container of its own, which is gone when the task stops. Up to ${data.max} at once.`}
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent>
          <RunnerSummary data={data} />
        </CardContent>
      </Card>
      <Card className="py-0">
        {up.length > 0 ? (
          <RunnerTable runners={up} now={now} />
        ) : (
          <CardContent className="py-4">
            <Empty className="border py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ContainerIcon />
                </EmptyMedia>
                <EmptyTitle>No containers running</EmptyTitle>
                <EmptyDescription>
                  One is started when a task needs it, and ends with the task.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
        )}
      </Card>
      <History now={now} />
    </Page>
  );
}

/** Every container there has been, by the day it started, going back as far as there are any. */
function History({ now }: { now: number }) {
  const query = useRunnerHistory();
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  // The day headings change at midnight: worked out again each minute, not each second.
  const minute = Math.floor(now / 60_000) * 60_000;
  const days = useMemo(() => {
    // Pages are cut while new runners start, so one on the boundary can come twice.
    const seen = new Set<string>();
    const out: { day: string; runners: RunnerDto[] }[] = [];
    for (const runner of (query.data?.pages ?? []).flatMap((page) => page.runners)) {
      if (seen.has(runner.id) || isUp(runner)) continue;
      seen.add(runner.id);
      const day = formatDay(runner.startedAt, minute);
      if (out.at(-1)?.day === day) out.at(-1)!.runners.push(runner);
      else out.push({ day, runners: [runner] });
    }
    return out;
  }, [query.data, minute]);

  if (query.error && !query.data) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{errorMessage(query.error)}</AlertDescription>
      </Alert>
    );
  }
  if (days.length === 0) return null;
  return (
    <section
      className="grid animate-reveal gap-3 motion-reduce:animate-none"
      aria-labelledby="history"
    >
      <h2 id="history" className="text-sm font-medium">
        History
      </h2>
      {days.map(({ day, runners }) => (
        <Card key={day} className="gap-2 pb-0">
          <CardHeader>
            <CardTitle>
              {day}
              <span className="ml-2 font-normal text-muted-foreground">{runners.length}</span>
            </CardTitle>
          </CardHeader>
          <EndedRunners runners={runners} now={now} clock />
        </Card>
      ))}
      <LoadMore more={query.hasNextPage} loading={query.isFetchingNextPage} onLoad={loadMore} />
    </section>
  );
}

/** Every container the factory has on this machine: what runs in it, and a way to stop it. */
function Sandboxes() {
  const query = useSandboxes();
  const now = useNow();
  const sandboxes = query.data?.sandboxes ?? [];
  const runtime = query.data?.runtime ?? "the container runtime";

  if (query.isPending) return null;
  return (
    <Page>
      <PageHeader
        title="Containers"
        description={
          query.data
            ? `${sandboxes.length} ${sandboxes.length === 1 ? "sandbox" : "sandboxes"} in ${runtime} on this machine. Each task works in one of its own.`
            : undefined
        }
      />

      {query.error && !containersUnavailable(query.error) && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(query.error)}</AlertDescription>
        </Alert>
      )}

      {(query.data || containersUnavailable(query.error)) && (
        <Card className="py-0">
          {containersUnavailable(query.error) ? (
            <CardContent className="py-4">
              <Empty className="border py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ContainerIcon />
                  </EmptyMedia>
                  <EmptyTitle>No containers here</EmptyTitle>
                  <EmptyDescription>
                    This factory&apos;s sandboxes are not containers on the API&apos;s machine, so
                    there is nothing to list. Each task&apos;s page shows what its sandbox is doing.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          ) : sandboxes.length === 0 ? (
            <CardContent className="py-4">
              <Empty className="border py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ContainerIcon />
                  </EmptyMedia>
                  <EmptyTitle>No containers</EmptyTitle>
                  <EmptyDescription>
                    One is started for a task when an agent begins work, and removed when it stops.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          ) : (
            <SandboxList sandboxes={sandboxes} runtime={runtime} now={now} />
          )}
        </Card>
      )}
    </Page>
  );
}
