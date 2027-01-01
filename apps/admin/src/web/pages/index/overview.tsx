import { Link } from "react-router";
import type { IndexState } from "@af/admin-api";
import { AttentionIn } from "@/components/attention";
import { TEXT_LINK } from "@/components/code";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Page, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Ago, Running } from "@/components/time";
import { Button } from "@/components/ui/button";
import type { Json } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { RUN_WORDS } from "@/lib/index-words";
import { to } from "@/lib/links";
import { useOverview } from "@/lib/overview";

/** Whether chats can rely on the index. */
export function IndexOverviewPage() {
  const { query } = useOverview();
  return (
    <Page title="Overview" tab="Codebase index">
      <OfArea area="index">
        <AttentionIn area="index" />
        <Loaded query={query}>
          {({ index: { data } }) =>
            data && (
              <>
                <Numbers index={data} />
                <LastRun index={data} />
              </>
            )
          }
        </Loaded>
      </OfArea>
    </Page>
  );
}

function Numbers({ index }: { index: Json<IndexState> }) {
  const { asOf, repositories, read, waiting, failing, files, running } = index;
  return (
    <Stats>
      <Stat label="Up to date as of" value={<Ago at={asOf} />} to={to.runs} />
      <Stat
        label="Repositories"
        value={formatNumber(read)}
        hint={
          read === repositories
            ? `${formatNumber(files)} files`
            : `of ${formatNumber(repositories)} on the code hosts`
        }
        to={to.repositories()}
      />
      <Stat
        label="Waiting"
        value={formatNumber(waiting)}
        hint={!waiting ? undefined : running ? "This run reads them" : "The next run reads them"}
        to={waiting ? to.repositories({ state: "waiting" }) : undefined}
      />
      <Stat
        label="Could not be read"
        value={formatNumber(failing)}
        to={failing ? to.repositories({ state: "failed" }) : undefined}
      />
    </Stats>
  );
}

function LastRun({ index: { running, last } }: { index: Json<IndexState> }) {
  const run = running ?? last;
  return (
    <Section
      title={running ? "Running now" : "Last run"}
      actions={
        <Link to={to.runs} className={TEXT_LINK}>
          All runs
        </Link>
      }
    >
      <Panel className="p-4">
        {run ? (
          <Facts>
            <Fact label="State">
              <State word={RUN_WORDS[run.outcome]} />
            </Fact>
            <Fact label="Started">
              {running ? (
                <>
                  <Running since={run.startedAt} /> ago
                </>
              ) : (
                <Ago at={run.startedAt} />
              )}
            </Fact>
            <Fact label="Read">{formatNumber(run.read)}</Fact>
            <Fact label="Could not be read">{formatNumber(run.failed)}</Fact>
          </Facts>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            There has been no run yet.
            <Button asChild>
              <Link to={to.runs}>Start the first one</Link>
            </Button>
          </div>
        )}
      </Panel>
    </Section>
  );
}
