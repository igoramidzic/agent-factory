import { ContainerIcon } from "lucide-react";
import { Page, PageHeader } from "@/components/layout/page";
import { SandboxList } from "@/components/sandbox-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { containersUnavailable, useSandboxes } from "@/hooks/use-sandboxes";
import { errorMessage } from "@/lib/format";

/** Every container the factory has on this machine: what runs in it, and a way to stop it. */
export function ContainersPage() {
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
