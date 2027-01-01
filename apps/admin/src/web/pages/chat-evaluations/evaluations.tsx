import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { ChatEvaluationList, ChatEvaluationRow } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { ShareBar } from "@/components/bars";
import { ROW_LINK } from "@/components/code";
import { Choose, CompareBar, type Selection } from "@/components/evaluations/compare-bar";
import { CostOf } from "@/components/evaluations/cost";
import { RunningCard } from "@/components/evaluations/running-card";
import { Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Nothing, Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { chatSizeOf, chatTitleOf } from "@/lib/chat-evaluations/names";
import { costParts } from "@/lib/chat-evaluations/use";
import { chatWord, shortWord, tallyText } from "@/lib/chat-evaluations/words";
import { useFilters } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { ChatRunnerNotice, JudgeLabel, StopButton } from "./frame";
import { MarkBox } from "./mark";

type Evaluation = Json<ChatEvaluationRow>;

/** Evaluations on one page, as many as the server hands out. */
const LIST = 20;

export function ChatEvaluationsPage() {
  const filters = useFilters();
  const [picked, setPicked] = useState<string[]>([]);
  const selection = { chosen: picked, set: setPicked };
  const query = useApi<ChatEvaluationList>(
    "/chat-evaluations",
    { skip: (filters.page - 1) * LIST },
    { every: (last) => (last?.active.length ? LIVE_MS : 6 * LIVE_MS) },
  );
  return (
    <Page title="Evaluations" tab="Evaluations of the chats">
      <Actions>
        <Button asChild>
          <Link to={to.newChatEvaluation()}>
            <PlusIcon />
            New evaluation
          </Link>
        </Button>
      </Actions>
      <ChatRunnerNotice />
      <Loaded query={query}>
        {({ active, total, rows }) => {
          if (!active.length && !total) return <First />;
          return (
            <>
              {active.length > 0 && (
                <Section title="Running now">
                  {active.map((evaluation) => (
                    <RunningOne key={evaluation.id} evaluation={evaluation} />
                  ))}
                </Section>
              )}
              <Section
                title="Past evaluations"
                description="Choose up to four that held test chats to compare them in a report."
              >
                <Paged
                  filters={filters}
                  total={total}
                  size={LIST}
                  shown={rows.length}
                  none={<Nothing>None has ended yet.</Nothing>}
                >
                  <Past evaluations={rows} selection={selection} />
                </Paged>
              </Section>
              <CompareBar selection={selection} to={to.newChatReport} />
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const Started = ({ evaluation: { createdAt, startedBy } }: { evaluation: Evaluation }) => (
  <>
    <Ago at={createdAt} />
    {startedBy && ` by ${startedBy}`}
  </>
);

/** What came out so far, in one line. */
function soFar({ short, long, judged }: Evaluation): string {
  const right = long?.score?.tries;
  return [
    short && tallyText(short.tally),
    right && `${formatNumber(right.count)} of ${formatNumber(right.of)} long chats right`,
    judged?.pairs.of &&
      `${formatNumber(judged.pairs.count)} of ${formatNumber(judged.pairs.of)} pairs right`,
  ]
    .filter(Boolean)
    .join(", ");
}

function RunningOne({ evaluation }: { evaluation: Evaluation }) {
  const { id, kind, trials } = evaluation;
  const came = soFar(evaluation);
  return (
    <RunningCard
      to={to.chatEvaluation(id)}
      title={chatTitleOf(evaluation)}
      mark={kind === "judges" && <JudgeLabel />}
      about={
        <>
          {chatSizeOf(evaluation)}. Started <Started evaluation={evaluation} />
        </>
      }
      over={trials.done}
      all={trials.of}
      actions={<StopButton evaluation={evaluation} />}
    >
      {came && <p className="border-t pt-3 text-muted-foreground tabular-nums">So far: {came}</p>}
    </RunningCard>
  );
}

const Past = ({ evaluations, selection }: { evaluations: Evaluation[]; selection: Selection }) => (
  <Table>
    <Head>
      <Row>
        <Column className="w-8">
          <span className="sr-only">Chosen</span>
        </Column>
        <Column>Evaluation</Column>
        <Column>Result</Column>
        <Column className="max-md:hidden">Long chats</Column>
        <Column className="max-md:hidden">Short chats</Column>
        <Column>State</Column>
        <Column className="max-2xl:hidden">Judge</Column>
        <Column className={cn(NUMBER, "max-xl:hidden")}>Cost</Column>
        <Column className="max-sm:hidden">Started</Column>
      </Row>
    </Head>
    <Body>
      {evaluations.map((row) => {
        const { id, kind, state, trials, judge, use, lost, createdAt } = row;
        return (
          <Row key={id}>
            <Cell>
              {kind === "chats" && trials.done > 0 && (
                <Choose id={id} name={chatTitleOf(row)} selection={selection} />
              )}
            </Cell>
            <Cell className="min-w-44">
              <div className="flex flex-wrap items-center gap-x-2">
                <Link
                  to={to.chatEvaluation(id)}
                  data-row
                  className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
                >
                  {chatTitleOf(row)}
                </Link>
                {kind === "judges" && <JudgeLabel />}
              </div>
              <p className="text-muted-foreground">{chatSizeOf(row)}</p>
              <p className="text-muted-foreground tabular-nums md:hidden">{soFar(row)}</p>
            </Cell>
            <Cell>
              <MarkBox evaluation={row} />
            </Cell>
            {kind === "judges" ? (
              <Cell colSpan={2} className="max-md:hidden">
                <Judged judged={row.judged} />
              </Cell>
            ) : (
              <>
                <Cell className="max-md:hidden">
                  <Long long={row.long} />
                </Cell>
                <Cell className="max-md:hidden">
                  <Short short={row.short} />
                </Cell>
              </>
            )}
            <Cell>
              <State word={chatWord(row)} />
              {state !== "finished" && (
                <p className="pl-5.5 whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatNumber(trials.done)} of {formatNumber(trials.of)}
                </p>
              )}
            </Cell>
            <Cell className="max-2xl:hidden">{judge ? modelName(judge) : "–"}</Cell>
            <Cell className={cn(NUMBER, "max-xl:hidden")}>
              <CostOf parts={costParts(row, use)} lost={lost} />
            </Cell>
            <Cell className="text-muted-foreground max-sm:hidden">
              <Ago at={createdAt} />
            </Cell>
          </Row>
        );
      })}
    </Body>
  </Table>
);

const None = ({ children = "–" }: { children?: string }) => (
  <span className="text-muted-foreground">{children}</span>
);

/** One share, large enough to compare it with those around it. */
const Large = ({ value, children }: { value: number; children: string }) => (
  <div className="grid w-40 gap-1.5">
    <p className="flex items-baseline gap-1.5 whitespace-nowrap text-muted-foreground tabular-nums">
      <span className="text-xl leading-6 font-semibold tracking-tight text-foreground">
        {Math.round(value)}%
      </span>
      {children}
    </p>
    <ShareBar share={value / 100} />
  </div>
);

function Long({ long }: Pick<Evaluation, "long">) {
  if (!long) return <None />;
  return long.score ? (
    <Large value={long.score.right.value}>done right</Large>
  ) : (
    <None>None yet</None>
  );
}

function Short({ short }: Pick<Evaluation, "short">) {
  if (!short) return <None />;
  const { passed, tally } = short;
  return (
    <>
      <State word={shortWord(short)} />
      {!(passed && tally.works === short.tests) && (
        <p className="pl-5.5 text-muted-foreground tabular-nums">{tallyText(tally)}</p>
      )}
    </>
  );
}

function Judged({ judged }: Pick<Evaluation, "judged">) {
  if (!judged?.pairs.of) return <None>None yet</None>;
  return <Large value={(100 * judged.pairs.count) / judged.pairs.of}>of the pairs right</Large>;
}

/** What this is, while there is none. */
const First = () => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is no evaluation yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        An evaluation runs test chats with a model of your choice. Short chats check that every tool
        works. In long chats, a second model plays the person, and a judge grades the result.
        Nothing reaches a real GitLab or Jira.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChatEvaluation()}>Start the first one</Link>
    </Button>
  </Panel>
);
