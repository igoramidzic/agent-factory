import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { EvaluationKind, EvaluationList, EvaluationRow } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { ShareBar } from "@/components/bars";
import { ROW_LINK } from "@/components/code";
import { Choose, CompareBar, type Selection } from "@/components/evaluations/compare-bar";
import { RunningCard } from "@/components/evaluations/running-card";
import { Choice, Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Nothing, Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { sizeOf, titleOf } from "@/lib/review-evaluations/names";
import { countsOf, handledIn, isQueued } from "@/lib/review-evaluations/results";
import { EVALUATION_KINDS, evaluationWord } from "@/lib/review-evaluations/words";
import { cn } from "@/lib/utils";
import { StopButton } from "./actions";
import { KindLabel, Progress, RunnerNotice, useRunner } from "./frame";

type Evaluation = Json<EvaluationRow>;

/** Evaluations on one page. Each has many trials, so the server hands out fewer than of other rows. */
const LIST = 20;

type Shown = EvaluationList["kind"];
const SHOWN: Shown[] = ["all", "reviews", "judges"];
const NONE: Record<Shown, string> = {
  all: "None has ended yet.",
  reviews: "No evaluation of a reviewer has ended yet.",
  judges: "No evaluation of a judge has ended yet.",
};
/** What came out of one. That of a judge says how many of the known grades it gave as well. */
const MEASURE: Record<EvaluationKind, string> = { reviews: "Score", judges: "Grades right" };

export function EvaluationsPage() {
  const filters = useFilters();
  const [picked, setPicked] = useState<string[]>([]);
  const selection = { chosen: picked, set: setPicked };
  const { data: runner } = useRunner();
  const possible = runner?.state !== "off" && runner?.state !== "new";
  const chosen = SHOWN.find((kind) => kind === filters.get("kind")) ?? "all";
  const query = useApi<EvaluationList>(
    "/evaluations",
    { kind: chosen, skip: (filters.page - 1) * LIST },
    { every: (last) => (last?.active.length ? LIVE_MS : 6 * LIVE_MS) },
  );
  return (
    <Page title="Evaluations" tab="Evaluations of auto review">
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
        {({ active, kind, rows, totals }) => {
          if (!active.length && !totals.reviews && !totals.judges) return <First />;
          const counts = { ...totals, all: totals.reviews + totals.judges };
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
              <Section
                title="Past evaluations"
                description={
                  totals.reviews > 0 &&
                  "Choose up to four that tried a reviewer to compare them in a report."
                }
                actions={
                  <Choice
                    filters={filters}
                    name="kind"
                    label="What the models were tried as"
                    options={SHOWN.map((kind) => ({
                      value: kind,
                      label: kind === "all" ? "All" : EVALUATION_KINDS[kind].all,
                      count: counts[kind],
                    }))}
                  />
                }
              >
                <Paged
                  filters={filters}
                  total={counts[kind]}
                  size={LIST}
                  shown={rows.length}
                  none={<Nothing>{NONE[kind]}</Nothing>}
                >
                  {/* While the other kind loads, these are still those of the one before. */}
                  <Past kind={kind} evaluations={rows} selection={selection} />
                </Paged>
              </Section>
              <CompareBar selection={selection} to={to.newReport} />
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
      mark={<KindLabel kind={evaluation.kind} />}
      about={
        <>
          {sizeOf(evaluation)}. Started <Started evaluation={evaluation} />
        </>
      }
      over={over}
      all={all}
      actions={<StopButton evaluation={evaluation} />}
    >
      {evaluation.score !== null && (
        <p className="border-t pt-3 text-muted-foreground">
          {MEASURE[evaluation.kind]} so far: <ScoreOf evaluation={evaluation} />
        </p>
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
            <div className="flex flex-wrap items-center gap-x-2">
              <Link
                to={to.evaluation(evaluation.id)}
                className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
              >
                {titleOf(evaluation)}
              </Link>
              <KindLabel kind={evaluation.kind} />
            </div>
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

const Past = ({
  kind,
  evaluations,
  selection,
}: {
  kind: Shown;
  evaluations: Evaluation[];
  selection: Selection;
}) => (
  <Table>
    <Head>
      <Row>
        {kind !== "judges" && (
          <Column className="w-8">
            <span className="sr-only">Chosen</span>
          </Column>
        )}
        <Column>Evaluation</Column>
        <Column className="max-md:hidden">{kind === "all" ? "Result" : MEASURE[kind]}</Column>
        <Column>State</Column>
        {kind !== "judges" && <Column className="max-md:hidden">Judge</Column>}
        <Column className={cn(NUMBER, "max-lg:hidden")}>Tokens</Column>
        <Column className="max-sm:hidden">Started</Column>
      </Row>
    </Head>
    <Body>
      {evaluations.map((row) => (
        <Row key={row.id}>
          {kind !== "judges" && (
            <Cell>
              {row.kind === "reviews" && row.trials.done > 0 && (
                <Choose id={row.id} name={titleOf(row)} selection={selection} />
              )}
            </Cell>
          )}
          <Cell className="min-w-44">
            <div className="flex flex-wrap items-center gap-x-2">
              <Link
                to={to.evaluation(row.id)}
                data-row
                className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
              >
                {titleOf(row)}
              </Link>
              {kind === "all" && <KindLabel kind={row.kind} />}
            </div>
            <p className="text-muted-foreground">{sizeOf(row)}</p>
            <p className="text-muted-foreground md:hidden">
              {MEASURE[row.kind]}: <ScoreOf evaluation={row} />
              {row.judge && `, graded by ${modelName(row.judge)}`}
            </p>
          </Cell>
          <Cell className="max-md:hidden">
            {/* In one column the two measures would look alike. */}
            <Result evaluation={row} named={kind === "all"} />
          </Cell>
          <Cell>
            <State word={evaluationWord(row)} />
            {row.state !== "finished" && <Done evaluation={row} />}
          </Cell>
          {kind !== "judges" && (
            <Cell className="max-md:hidden">{row.judge && modelName(row.judge)}</Cell>
          )}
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

/** What came out of a past one, large enough to compare it with those around it. */
function Result({ evaluation, named }: { evaluation: Evaluation; named: boolean }) {
  const { kind, score } = evaluation;
  if (score === null) return <ScoreOf evaluation={evaluation} />;
  return (
    <div className="grid w-40 gap-1.5">
      <p className="flex items-baseline gap-1 whitespace-nowrap text-muted-foreground tabular-nums">
        <span className="text-xl leading-6 font-semibold tracking-tight text-foreground">
          {Math.round(score)}
          {kind === "judges" && "%"}
        </span>{" "}
        {kind === "reviews" && "of 100"}
        {named && <span className="ml-auto">{MEASURE[kind]}</span>}
      </p>
      <ShareBar share={score / 100} />
    </div>
  );
}

/** Where only the size of a change was tried there is no score, and that is what it says instead. */
const ScoreOf = ({ evaluation: { kind, score, handles } }: { evaluation: Evaluation }) => (
  <span className="whitespace-nowrap text-foreground tabular-nums">
    {score !== null ? (
      `${Math.round(score)}${kind === "judges" ? "%" : " of 100"}`
    ) : handles ? (
      handledIn(handles)
    ) : (
      <span className="text-muted-foreground">–</span>
    )}
  </span>
);

/** What this is, while there is none. */
const First = () => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is no evaluation yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        A model reviews pull requests in which bugs were planted, and gets a score for what it
        finds. Afterwards, up to four evaluations can be compared in a report. Nothing is written to
        a code host.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newEvaluation()}>Start the first one</Link>
    </Button>
  </Panel>
);
