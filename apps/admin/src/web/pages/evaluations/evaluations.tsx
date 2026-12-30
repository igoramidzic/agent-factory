import { PlusIcon } from "lucide-react";
import { Link } from "react-router";
import type { EvaluationList, EvaluationRow } from "@af/admin-api";
import { ROW_LINK } from "@/components/code";
import { Progress, RunnerNotice, useRunner } from "@/components/evaluation-bits";
import { Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Panel, Section, Actions } from "@/components/page";
import { RunningCard } from "@/components/running-card";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { countsOf, handledIn, isQueued, namesOf, sizeOf, titleOf } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { evaluationWord } from "@/lib/words";
import { StopButton } from "./actions";

type Evaluation = Json<EvaluationRow>;

/** Evaluations on one page. Each has many trials, so the server hands out fewer than of other rows. */
const LIST = 20;
/** Models that a row has room for. */
const NAMED = 3;

export function EvaluationsPage() {
  const filters = useFilters();
  const { data: runner } = useRunner();
  const possible = runner?.state !== "off" && runner?.state !== "new";
  const query = useApi<EvaluationList>(
    "/evaluations",
    { skip: (filters.page - 1) * LIST },
    { every: (last) => (last?.active.length ? LIVE_MS : 6 * LIVE_MS) },
  );
  return (
    <Page title="Evaluator">
      <Actions>
        {possible && (
          <Button asChild>
            <Link to={to.newEvaluation()}>
              <PlusIcon />
              New evaluation
            </Link>
          </Button>
        )}
      </Actions>
      <RunnerNotice />
      <Loaded query={query}>
        {({ active, total, rows }) => {
          if (!active.length && !total) return <First />;
          const queued = active.filter(isQueued);
          const running = active.filter((one) => !isQueued(one));
          return (
            <>
              {running.length > 0 && (
                <Section title="Running now">
                  {running.map((evaluation) => (
                    <RunningOne key={evaluation.id} evaluation={evaluation} />
                  ))}
                </Section>
              )}
              {queued.length > 0 && (
                <Section title={<Counted count={queued.length}>Queue</Counted>}>
                  <Queue evaluations={queued} />
                </Section>
              )}
              <Section title={<Counted count={total}>Past evaluations</Counted>}>
                <Paged
                  filters={filters}
                  total={total}
                  size={LIST}
                  shown={rows.length}
                  none={<Nothing>None has ended yet.</Nothing>}
                >
                  <Past evaluations={rows} />
                </Paged>
              </Section>
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const Counted = ({ count, children }: { count: number; children: string }) => (
  <>
    {children}{" "}
    <span className="font-normal text-muted-foreground tabular-nums">{formatNumber(count)}</span>
  </>
);

const Started = ({ evaluation: { createdAt, startedBy } }: { evaluation: Evaluation }) => (
  <>
    <Ago at={createdAt} />
    {startedBy && ` by ${startedBy}`}
  </>
);

function RunningOne({ evaluation }: { evaluation: Evaluation }) {
  const { over, all } = countsOf(evaluation.trials);
  return (
    <RunningCard
      to={to.evaluation(evaluation.id)}
      title={titleOf(evaluation)}
      about={
        <>
          {sizeOf(evaluation)}. Started <Started evaluation={evaluation} />
        </>
      }
      over={over}
      all={all}
      actions={<StopButton evaluation={evaluation} />}
    >
      {evaluation.models.some(({ score }) => score !== null) && (
        <div className="grid gap-1.5 border-t pt-3">
          <p className="text-muted-foreground">Scores so far</p>
          <Scores evaluation={evaluation} />
        </div>
      )}
    </RunningCard>
  );
}

/** They run one after the other, in this order. */
const Queue = ({ evaluations }: { evaluations: Evaluation[] }) => (
  <Panel>
    <ol className="divide-y">
      {evaluations.map((evaluation, index) => (
        <li
          key={evaluation.id}
          className="relative flex items-center gap-4 px-4 py-2.5 hover:bg-foreground/[0.03]"
        >
          <span className="w-4 text-right text-muted-foreground tabular-nums">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <Link
              to={to.evaluation(evaluation.id)}
              className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
            >
              {titleOf(evaluation)}
            </Link>
            <p className="text-muted-foreground">{sizeOf(evaluation)}</p>
          </div>
          <p className="text-right text-muted-foreground max-sm:hidden">
            <Started evaluation={evaluation} />
          </p>
          <StopButton evaluation={evaluation} />
        </li>
      ))}
    </ol>
  </Panel>
);

const Past = ({ evaluations }: { evaluations: Evaluation[] }) => (
  <Table>
    <Head>
      <Row>
        <Column>Evaluation</Column>
        <Column>State</Column>
        <Column className="max-md:hidden">Score</Column>
        <Column className={cn(NUMBER, "max-lg:hidden")}>Tokens</Column>
        <Column className="max-sm:hidden">Started</Column>
      </Row>
    </Head>
    <Body>
      {evaluations.map((row) => (
        <Row key={row.id}>
          <Cell className="min-w-44">
            <Link
              to={to.evaluation(row.id)}
              data-row
              className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
            >
              {titleOf(row)}
            </Link>
            <p className="text-muted-foreground">{sizeOf(row)}</p>
            <div className="mt-1 md:hidden">
              <Scores evaluation={row} />
            </div>
          </Cell>
          <Cell>
            <State word={evaluationWord(row)} />
            {row.state !== "finished" && <Done evaluation={row} />}
          </Cell>
          <Cell className="max-md:hidden">
            <Scores evaluation={row} />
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

function Done({ evaluation: { trials, state } }: { evaluation: Evaluation }) {
  const { over, all } = countsOf(trials);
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
function Scores({ evaluation: { models } }: { evaluation: Evaluation }) {
  const name = namesOf(models);
  return (
    <ul className="grid max-w-72 gap-0.5">
      {models.slice(0, NAMED).map((model) => (
        <li key={name(model)} className="flex flex-wrap items-baseline gap-x-4">
          <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{name(model)}</span>
          <span className="ml-auto whitespace-nowrap tabular-nums">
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
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is no evaluation yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        Models review pull requests in which bugs were planted, and get a score for what they find.
        Nothing is written to a code host.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newEvaluation()}>Start the first one</Link>
    </Button>
  </Panel>
);
