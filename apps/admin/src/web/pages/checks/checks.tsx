import { PlusIcon } from "lucide-react";
import { Link } from "react-router";
import type { CheckRunList, CheckRunRow } from "@af/admin-api";
import { modelNames } from "@af/core/model-name";
import { ROW_LINK } from "@/components/code";
import { Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Panel, Section, Actions } from "@/components/page";
import { RunningCard } from "@/components/running-card";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { checksTitle, partsOf, runWord, tallyOf } from "@/lib/checks";
import { useFilters } from "@/lib/filters";
import { count, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { BrokenRunner, StopButton } from "./frame";

/** Runs on one page, as many as the server hands out. */
const LIST = 20;

export function ChecksPage() {
  const filters = useFilters();
  const query = useApi<CheckRunList>(
    "/checks",
    { skip: (filters.page - 1) * LIST },
    { every: (last) => (last?.active.length ? LIVE_MS : 6 * LIVE_MS) },
  );
  return (
    <Page title="Test chats">
      <Actions>
        <Button asChild>
          <Link to={to.newChecks()}>
            <PlusIcon />
            New run
          </Link>
        </Button>
      </Actions>
      <BrokenRunner />
      <Loaded query={query}>
        {({ active, total, rows }) => {
          if (!active.length && !total) return <First />;
          return (
            <>
              {active.length > 0 && (
                <Section title="Running now">
                  {active.map((run) => (
                    <RunningOne key={run.id} run={run} />
                  ))}
                </Section>
              )}
              <Section title="Past runs">
                <Paged
                  filters={filters}
                  total={total}
                  size={LIST}
                  shown={rows.length}
                  none={<Nothing>None has ended yet.</Nothing>}
                >
                  <Past runs={rows} />
                </Paged>
              </Section>
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

function RunningOne({ run }: { run: Json<CheckRunRow> }) {
  const tally = tallyOf(run.models);
  const all = Object.values(tally).reduce((sum, value) => sum + value, 0);
  const parts = partsOf(tally);
  return (
    <RunningCard
      to={to.checkRun(run.id)}
      title={checksTitle(run)}
      about={
        <>
          {count(run.models.length, "model")}. Started <Ago at={run.createdAt} />
          {run.startedBy && ` by ${run.startedBy}`}
        </>
      }
      over={all - tally.open}
      all={all}
      actions={<StopButton run={run} />}
    >
      {parts && <p className="border-t pt-3 tabular-nums">So far: {parts}</p>}
    </RunningCard>
  );
}

const Past = ({ runs }: { runs: Json<CheckRunRow>[] }) => (
  <Table>
    <Head>
      <Row>
        <Column>Run</Column>
        <Column>Result</Column>
        <Column className="max-lg:hidden">Commit</Column>
        <Column className={cn(NUMBER, "max-lg:hidden")}>Tokens</Column>
        <Column className="max-sm:hidden">Started</Column>
      </Row>
    </Head>
    <Body>
      {runs.map((row) => (
        <Row key={row.id}>
          <Cell className="min-w-44">
            <Link
              to={to.checkRun(row.id)}
              data-row
              className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
            >
              {checksTitle(row)}
            </Link>
          </Cell>
          <Cell>
            <State word={runWord(row)} />
            <ul className="text-muted-foreground tabular-nums">
              {row.models.map(({ model, tally }) => (
                <li key={model} className="[overflow-wrap:anywhere]">
                  {row.models.length > 1 &&
                    `${modelNames(row.models.map(({ model }) => model)).get(model)}: `}
                  {partsOf(tally)}
                </li>
              ))}
            </ul>
          </Cell>
          <Cell className="font-mono text-[0.8125rem] text-muted-foreground max-lg:hidden">
            {row.revision ?? "–"}
          </Cell>
          <Cell className={cn(NUMBER, "max-lg:hidden")}>{formatShort(row.used)}</Cell>
          <Cell className="text-muted-foreground max-sm:hidden">
            <Ago at={row.createdAt} />
          </Cell>
        </Row>
      ))}
    </Body>
  </Table>
);

/** What this is, while there is none. */
const First = () => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">Nothing was tested yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        A model answers in each test chat as in any other. Then it is checked which tools it called
        and what it changed. Nothing reaches a real GitLab or Jira.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChecks()}>Start the first run</Link>
    </Button>
  </Panel>
);
