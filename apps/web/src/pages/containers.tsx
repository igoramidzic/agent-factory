import type { RunnersResponse } from "@af/core/api-contract";
import { ContainerIcon } from "lucide-react";
import { Page, PageHeader } from "@/components/layout/page";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { isUp, useRunners } from "@/hooks/use-runners";
import { containersUnavailable, useSandboxes } from "@/hooks/use-sandboxes";
import { errorMessage } from "@/lib/format";

/** Deployed with a machine per task: the machines. Otherwise: the containers on this one. */
export function ContainersPage() {
  const runners = useRunners();
  if (runners.data) return <Runners data={runners.data} error={runners.error} />;
  if (runners.isPending) {
    return (
      <Page>
        <PageHeader title="Containers" />
        <Skeleton className="h-24" />
      </Page>
    );
  }
  return <Sandboxes />;
}

function Runners({ data, error }: { data: RunnersResponse; error: Error | null }) {
  const now = useNow();
  const up = data.runners.filter(isUp);
  const ended = data.runners.length - up.length;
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
      {ended > 0 && (
        <Card className="gap-2 pb-0">
          <CardHeader>
            <CardTitle>Recently ended</CardTitle>
          </CardHeader>
          <EndedRunners runners={data.runners} now={now} />
        </Card>
      )}
    </Page>
  );
}

/** Every container the factory has on this machine: what runs in it, and a way to stop it. */
function Sandboxes() {
  const query = useSandboxes();
  const now = useNow();
  const sandboxes = query.data?.sandboxes ?? [];
  const runtime = query.data?.runtime ?? "the container runtime";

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

      <Card className="py-0">
        {query.isPending ? (
          <CardContent className="grid gap-2 py-4">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </CardContent>
        ) : containersUnavailable(query.error) ? (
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
    </Page>
  );
}
