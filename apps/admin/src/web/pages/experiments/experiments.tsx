import { Link } from "react-router";
import type { ExperimentRow, Listed } from "@af/admin-api";
import { Progress } from "@/components/experiment-bits";
import { Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { handledIn, namesOf, sizeOf, titleOf } from "@/lib/experiments";
import { useFilters } from "@/lib/filters";
import { formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { experimentWord } from "@/lib/words";
import { Frame } from "./frame";

/** Experiments on one page. Each has many trials, so the server hands out fewer than of other rows. */
const LIST = 20;
/** Models that a row has room for. */
const NAMED = 3;

export function ExperimentsPage() {
  const filters = useFilters();
  const query = useApi<Listed<ExperimentRow>>(
    "/experiments",
    { skip: (filters.page - 1) * LIST },
    {
      every: (last) =>
        last?.rows.some(({ state }) => state === "running") ? LIVE_MS : 6 * LIVE_MS,
    },
  );
  return (
    <Frame tab="experiments" title="Experiments">
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged filters={filters} total={total} size={LIST} shown={rows.length} none={<First />}>
            <Table>
              <Head>
                <Row>
                  <Column>Experiment</Column>
                  <Column>State</Column>
                  <Column className="max-md:hidden">Score</Column>
                  <Column className={cn(NUMBER, "max-lg:hidden")}>Tokens</Column>
                  <Column className="max-sm:hidden">Started</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => (
                  <Row key={row.id}>
                    <Cell className="min-w-44">
                      <Link
                        to={to.experiment(row.id)}
                        data-row
                        className="font-medium [overflow-wrap:anywhere] underline-offset-4 outline-none after:absolute after:inset-0 hover:underline"
                      >
                        {titleOf(row)}
                      </Link>
                      <p className="text-muted-foreground">{sizeOf(row)}</p>
                      <div className="mt-1 md:hidden">
                        <Scores experiment={row} />
                      </div>
                    </Cell>
                    <Cell>
                      <State word={experimentWord(row)} />
                      {row.state !== "finished" && <Done experiment={row} />}
                    </Cell>
                    <Cell className="max-md:hidden">
                      <Scores experiment={row} />
                    </Cell>
                    <Cell className={cn(NUMBER, "max-lg:hidden")}>{formatShort(row.used)}</Cell>
                    <Cell className="text-muted-foreground max-sm:hidden">
                      <Ago at={row.createdAt} />
                      {row.startedBy && <p>by {row.startedBy}</p>}
                    </Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Paged>
        )}
      </Loaded>
    </Frame>
  );
}

function Done({ experiment: { trials, state } }: { experiment: Json<ExperimentRow> }) {
  const over = trials.done + trials.failed;
  const all = over + trials.running + trials.waiting;
  return (
    <div className="mt-1 grid max-w-36 gap-1 text-muted-foreground">
      <Progress trials={trials} state={state} label="How far it is" />
      <span className="whitespace-nowrap tabular-nums">
        {formatNumber(over)} of {formatNumber(all)}
      </span>
    </div>
  );
}

/** The best models, with those next to each other that cannot be told apart. */
function Scores({ experiment: { models } }: { experiment: Json<ExperimentRow> }) {
  const name = namesOf(models);
  return (
    <ul className="grid max-w-72 gap-0.5">
      {models.slice(0, NAMED).map((model) => (
        <li key={name(model)} className="flex items-baseline justify-between gap-4">
          <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{name(model)}</span>
          <span className="whitespace-nowrap tabular-nums">
            {model.score !== null ? (
              Math.round(model.score)
            ) : model.handles ? (
              handledIn(model.handles)
            ) : (
              <span className="text-muted-foreground">–</span>
            )}
          </span>
        </li>
      ))}
      {models.length > NAMED && (
        <li className="text-muted-foreground">and {models.length - NAMED} more</li>
      )}
    </ul>
  );
}

/** What this is, while there is none. */
const First = () => (
  <div className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is no experiment yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        Choose models and pull requests. Each model reviews each of them, just as auto review would.
        A second model, the judge, then compares what it found with the bugs that were planted
        there. Nothing is written to a code host.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newExperiment()}>Start the first one</Link>
    </Button>
  </div>
);
