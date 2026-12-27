import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon, PlayIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { StartedRun } from "@af/admin-api";
import { Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago, Running } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, post, useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { errorMessage } from "@/lib/format";
import { to } from "@/lib/links";
import { RUN_WORDS } from "@/lib/words";
import { ResetDialog, ResetIcon } from "./reset-dialog";

const START = "/index/start";

/** The run that was asked for in a deployment, until the index knows of it. */
export function useStarting(): Json<StartedRun> | null {
  const client = useQueryClient();
  const { startsRuns } = useApp();
  const { data } = useApi<StartedRun | null>(START, {}, { enabled: startsRuns, every: LIVE_MS });
  const starting = data?.at;
  useEffect(() => {
    if (!starting) return undefined;
    // Once it has begun, the index can tell about it.
    return () =>
      void client.invalidateQueries({ predicate: ({ queryKey: [path] }) => path !== START });
  }, [client, starting]);
  return data ?? null;
}

/** Asks the deployed job for a run. What it reads is chosen on a page of its own. */
export function StartDeployed({
  starting,
  read,
}: {
  starting: Json<StartedRun> | null;
  /** Repositories of which the index has something. */
  read: number;
}) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const start = useMutation({
    mutationFn: (reset: boolean) => post<StartedRun>(START, { reset }),
    onSuccess: (run) => {
      setAsking(false);
      client.setQueryData([START, {}], run);
    },
    // Somebody else may have been faster.
    onError: () =>
      void client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => path === START || path === "/index",
      }),
  });
  const ask = () => {
    start.reset();
    setAsking(true);
  };
  if (starting && !starting.late)
    return (
      <Section
        title="A run is starting"
        description="Cloud Run gets the job ready, which can take a minute. Closing this page does not stop it."
        actions={<LogLink run={starting} />}
      >
        <Panel className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 p-4">
          <State word={RUN_WORDS.running}>
            {starting.reset ? "Starting, to reset the index" : "Starting"}
          </State>
          <span className="text-muted-foreground">
            started by {starting.by}, for <Running since={starting.at} />
          </span>
        </Panel>
      </Section>
    );
  return (
    <Section
      title="Start a run"
      description={
        <>
          A run reads what is new or has changed in the{" "}
          <Link to={to.indexChoice} className="text-foreground underline underline-offset-4">
            repositories that are chosen
          </Link>
          .
        </>
      }
      actions={
        <div className="flex flex-wrap gap-2">
          {read > 0 && (
            <Button variant="outline" disabled={start.isPending} onClick={ask}>
              <ResetIcon />
              Reset the index
            </Button>
          )}
          <Button disabled={start.isPending} onClick={() => start.mutate(false)}>
            <PlayIcon />
            {start.isPending ? "Starting…" : "Start a run"}
          </Button>
        </div>
      }
    >
      {start.error && !asking && (
        <p role="alert" className="text-destructive">
          {errorMessage(start.error)}
        </p>
      )}
      {starting && (
        <Panel className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4">
          <p className="flex max-w-3xl gap-3">
            <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              The run that {starting.by} started <Ago at={starting.at} /> has not said anything yet.
              The log of the job says why.
            </span>
          </p>
          <LogLink run={starting} />
        </Panel>
      )}
      <ResetDialog
        open={asking}
        onOpenChange={setAsking}
        read={read}
        pending={start.isPending}
        error={start.error}
        onReset={() => start.mutate(true)}
      />
    </Section>
  );
}

const LogLink = ({ run: { log } }: { run: Json<StartedRun> }) =>
  log && (
    <Button variant="outline" asChild>
      <a href={log} target="_blank" rel="noreferrer">
        <ExternalLinkIcon />
        Open its log
      </a>
    </Button>
  );
