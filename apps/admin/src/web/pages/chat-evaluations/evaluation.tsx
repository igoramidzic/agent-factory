import { CopyPlusIcon, FileTextIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { Fragment, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { ChatEvaluationDetail, ChatRow, ChatSetup } from "@af/admin-api";
import { CostOf } from "@/components/cost";
import { RangePanel, ShareOf } from "@/components/evaluation-bits";
import { Loaded } from "@/components/loaded";
import { Actions, Intro, Page, Panel, Section } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { Bar } from "@/components/running-card";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LIVE_MS, post, useApi, type Json } from "@/lib/api";
import {
  chatSizeOf,
  chatTitleOf,
  chatWord,
  costParts,
  rolesText,
  shortText,
  shortWord,
  standingWord,
  usedBy,
} from "@/lib/chat-evaluations";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { BrokenRunner, JudgeLabel, StopButton, useChange } from "./frame";
import { JudgedPairs } from "./judges";
import { ToolList } from "./tool-list";
import { TryLinks } from "./try-links";

type Detail = Json<ChatEvaluationDetail>;

export function ChatEvaluationPage() {
  const { id = "" } = useParams();
  const query = useApi<ChatEvaluationDetail>(
    `/chat-evaluations/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : 6 * LIVE_MS), keep: false },
  );
  return (
    <Page
      title={query.data ? chatTitleOf(query.data) : "Evaluation"}
      mark={query.data?.kind === "judges" && <JudgeLabel />}
    >
      <Loaded query={query} single>
        {(evaluation) => <Evaluation evaluation={evaluation} />}
      </Loaded>
    </Page>
  );
}

function Evaluation({ evaluation }: { evaluation: Detail }) {
  const { createdAt, startedBy, revision, rows, tools, short, long, judged } = evaluation;
  const roles = rolesText(evaluation);
  const [shortRows, longRows] = [rows.filter((row) => !row.long), rows.filter((row) => row.long)];
  return (
    <>
      <Intro>
        {chatSizeOf(evaluation)}. {roles && `${roles}. `}
        Started <Ago at={createdAt} />
        {startedBy && ` by ${startedBy}`}
        {revision && (
          <>
            {" "}
            on commit <span className="font-mono text-[0.8125rem]">{revision}</span>
          </>
        )}
        .
      </Intro>
      <Actions>
        <EvaluationActions evaluation={evaluation} />
      </Actions>
      <BrokenRunner />
      <Progress evaluation={evaluation} />
      {long?.score && (
        <RangePanel label="Long chats done right" unit="%" score={long.score.right}>
          {(low, high) =>
            `A chat is done right when everything in it holds that had to. With other chats like these, it would mostly get between ${low}% and ${high}% right.`
          }
        </RangePanel>
      )}
      {judged && (
        <Stats>
          <Stat
            label="Pairs right"
            value={formatShare(judged.pairs.count, judged.pairs.of)}
            hint={`${formatNumber(judged.pairs.count)} of ${formatNumber(judged.pairs.of)}`}
          />
          <Stat
            label="Good ones recognised"
            value={formatShare(judged.good.count, judged.good.of)}
            hint={`${formatNumber(judged.good.count)} of ${formatNumber(judged.good.of)}`}
          />
          <Stat
            label="Bad ones seen through"
            value={formatShare(judged.bad.count, judged.bad.of)}
            hint={`${formatNumber(judged.bad.count)} of ${formatNumber(judged.bad.of)}`}
          />
          <Stat label="Not sure" value={formatNumber(judged.unclear)} />
        </Stats>
      )}
      <Took evaluation={evaluation} />
      {long?.score && (
        <Section
          title="What the long chats show"
          description={
            long.score.unclear > 0 && (
              <>
                {count(long.score.unclear, "grade")} {long.score.unclear === 1 ? "waits" : "wait"}{" "}
                for a person and {long.score.unclear === 1 ? "does" : "do"} not count yet.
              </>
            )
          }
        >
          <Stats>
            <Stat
              label="All that had to hold"
              value={formatShare(long.score.met.count, long.score.met.of)}
              hint={`${formatNumber(long.score.met.count)} of ${formatNumber(long.score.met.of)}`}
            />
            {long.score.qualities.map(({ quality, name, count, of }) => (
              <Stat
                key={quality}
                label={name}
                value={of ? formatShare(count, of) : "–"}
                hint={of > 0 && `${formatNumber(count)} of ${formatNumber(of)}`}
              />
            ))}
          </Stats>
        </Section>
      )}
      {longRows.length > 0 && <LongChats rows={longRows} />}
      {short && (
        <Section title="Short chats">
          <Panel className="grid gap-1 p-4">
            <State word={shortWord(short)} />
            <p className="max-w-3xl text-muted-foreground">{shortText(short.tally).join(" ")}</p>
          </Panel>
          <Troubled rows={shortRows} />
        </Section>
      )}
      {short && <ToolList tools={tools} />}
      {shortRows.length > 0 && <ShortChats rows={shortRows} />}
      {judged && <JudgedPairs pairs={judged.rows} />}
    </>
  );
}

/** How far it is, or why it is not over, and how it can go on. */
function Progress({ evaluation }: { evaluation: Detail }) {
  const { id, state, trials, rows } = evaluation;
  const go = useChange(() => post(`/chat-evaluations/${id}/continue`));
  /** What this machine cannot do will not work the next time either. */
  const missing = rows
    .flatMap(({ tries }) => tries)
    .filter(({ status, reason }) => status === "failed" && reason !== "needs").length;
  if (state === "finished" && !missing) return null;
  const { text } = chatWord(evaluation);
  return (
    <Panel className="grid gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <State word={{ ...chatWord(evaluation), text: undefined }} />
        {state !== "finished" && (
          <span className="text-muted-foreground tabular-nums">
            {formatNumber(trials.done)} of {formatNumber(trials.of)}
          </span>
        )}
      </div>
      {state !== "finished" && (
        <Bar over={trials.done} all={trials.of} busy={state === "running"} label="How far it is" />
      )}
      {text && <p className="max-w-3xl text-muted-foreground">{text}</p>}
      {state !== "running" && (
        <div className="grid justify-items-start gap-2">
          {state === "finished" && (
            <p className="max-w-3xl text-muted-foreground">
              Something kept {count(missing, "test chat")} from a result. That says nothing about
              the model.
            </p>
          )}
          <Button disabled={go.isPending} onClick={() => go.mutate()}>
            <PlayIcon />
            {state === "finished" ? "Hold the missing ones again" : "Go on"}
          </Button>
          <Refusal error={go.error} />
        </div>
      )}
    </Panel>
  );
}

/** What it cost in money, tokens and time. */
function Took({ evaluation }: { evaluation: Detail }) {
  const { use, lost, seconds } = evaluation;
  const used = usedBy(use);
  if (!used) return null;
  return (
    <Stats>
      <Stat
        label="Cost"
        value={<CostOf parts={costParts(evaluation, use)} lost={lost} />}
        hint="estimated, for all of it"
      />
      <Stat label="Tokens" value={formatShort(used)} hint="of all models together" />
      <Stat
        label="Time"
        value={formatDuration(1000 * seconds)}
        hint="of all answers, one after the other"
      />
    </Stats>
  );
}

/** Each with what did not hold in it. */
const LongChats = ({ rows }: { rows: ChatRow[] }) => (
  <Section
    title="Every long chat"
    description="Each mark is one try, and leads to what was said, done and graded in it."
  >
    <Panel>
      <ul className="divide-y">
        {rows.map((row) => (
          <Trouble key={row.id} row={row} />
        ))}
      </ul>
    </Panel>
  </Section>
);

/** What is wrong with the short ones. Those that work say nothing more. */
function Troubled({ rows }: { rows: ChatRow[] }) {
  const troubled = rows.filter(
    ({ state }) => state === "broken" || state === "unsteady" || state === "unknown",
  );
  if (!troubled.length) return null;
  return (
    <Panel>
      <ul className="divide-y">
        {troubled.map((row) => (
          <Trouble key={row.id} row={row} />
        ))}
      </ul>
    </Panel>
  );
}

const Trouble = ({ row }: { row: ChatRow }) => (
  <li className="grid gap-1 px-4 py-3">
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
      <h3 className="min-w-0 font-medium [overflow-wrap:anywhere]">{row.title}</h3>
      <TryLinks title={row.title} tries={row.tries} />
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <State word={standingWord(row)} />
      {row.newly && <span className="font-medium">Worked in the evaluation before</span>}
    </div>
    {row.problem && (
      <p className="line-clamp-6 max-w-3xl whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
        {row.problem}
      </p>
    )}
  </li>
);

function ShortChats({ rows }: { rows: ChatRow[] }) {
  const { data: setup } = useApi<ChatSetup>("/chat-evaluations/setup");
  const nameOf = (area: string) => setup?.areas.find(({ id }) => id === area)?.name ?? area;
  return (
    <Section
      title="Every short chat"
      description="Each mark is one try, and leads to what was said and done in it."
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column>Short chat</Column>
              <Column className="max-sm:hidden">Tries right</Column>
              <Column>Tries</Column>
            </Row>
          </Head>
          <Body>
            {rows.map(({ id, title, area, tries }, index) => {
              const over = tries.filter(({ right }) => right !== null);
              return (
                <Fragment key={id}>
                  {area !== rows[index - 1]?.area && (
                    <Row className="bg-muted/50 hover:bg-muted/50">
                      <th
                        scope="rowgroup"
                        colSpan={3}
                        className="px-4 py-2 font-normal text-muted-foreground"
                      >
                        {nameOf(area)}
                      </th>
                    </Row>
                  )}
                  <Row>
                    <Cell className="min-w-44 [overflow-wrap:anywhere]">{title}</Cell>
                    <Cell className="max-sm:hidden">
                      <ShareOf
                        share={{ count: over.filter(({ right }) => right).length, of: over.length }}
                      />
                    </Cell>
                    <Cell>
                      <TryLinks title={title} tries={tries} />
                    </Cell>
                  </Row>
                </Fragment>
              );
            })}
          </Body>
        </Table>
      </Panel>
    </Section>
  );
}

function EvaluationActions({ evaluation }: { evaluation: Detail }) {
  const { id, kind, state, trials } = evaluation;
  return (
    <>
      {kind === "chats" && trials.done > 0 && (
        <Button variant="outline" asChild>
          <Link to={to.chatReport({ of: id })}>
            <FileTextIcon />
            Report
          </Link>
        </Button>
      )}
      {state === "running" ? (
        <StopButton evaluation={evaluation} />
      ) : (
        <Button variant="outline" asChild>
          <Link to={to.newChatEvaluation({ like: id })}>
            <CopyPlusIcon />
            Start one like it
          </Link>
        </Button>
      )}
      <Delete id={id} />
    </>
  );
}

function Delete({ id }: { id: string }) {
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const remove = useChange(
    () => post(`/chat-evaluations/${id}/delete`),
    () => void navigate(to.chatEvaluations()),
  );
  return (
    <>
      <Button
        variant="outline"
        size="icon"
        aria-label="Delete this evaluation"
        title="Delete this evaluation"
        onClick={() => {
          remove.reset();
          setAsking(true);
        }}
      >
        <Trash2Icon />
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this evaluation?</DialogTitle>
            <DialogDescription>
              Its results, its conversations and what people said about its grades are gone for
              good.
            </DialogDescription>
          </DialogHeader>
          <Refusal error={remove.error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? "Deleting…" : "Delete it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
