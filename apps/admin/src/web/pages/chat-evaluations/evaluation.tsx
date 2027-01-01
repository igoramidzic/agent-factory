import { CopyPlusIcon, FileTextIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { WatchedChatEvaluation } from "@af/admin-api";
import { CostOf } from "@/components/evaluations/cost";
import { Bar } from "@/components/evaluations/running-card";
import { Loaded } from "@/components/loaded";
import { Actions, Intro, Page, Panel } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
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
import { post, type Json } from "@/lib/api";
import { chatSizeOf, chatTitleOf, rolesText } from "@/lib/chat-evaluations/names";
import { costParts, usedBy } from "@/lib/chat-evaluations/use";
import { chatWord } from "@/lib/chat-evaluations/words";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { Areas, useEvaluation } from "./areas";
import { ChatRunnerNotice, JudgeLabel, StopButton, useChange } from "./frame";
import { JudgedPairs } from "./judges";
import { MarkPanel } from "./mark";
import { RightNow } from "./right-now";

type Detail = Json<WatchedChatEvaluation>;

export function ChatEvaluationPage() {
  const { id = "" } = useParams();
  const query = useEvaluation(id);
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
  const { createdAt, startedBy, revision, rows, judged } = evaluation;
  const roles = rolesText(evaluation);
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
      <ChatRunnerNotice />
      <Progress evaluation={evaluation} />
      <RightNow live={evaluation.live} />
      <MarkPanel evaluation={evaluation} />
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
      {rows.length > 0 && <Areas evaluation={evaluation} />}
      {judged && <JudgedPairs pairs={judged.rows} />}
    </>
  );
}

/** How far it is, or why it is not over, and how it can go on. */
function Progress({ evaluation }: { evaluation: Detail }) {
  const { id, state, trials, rows } = evaluation;
  const go = useChange(() => post(`/chat-evaluations/${id}/continue`));
  /** What cannot be done here will not work the next time either. */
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

function EvaluationActions({ evaluation }: { evaluation: Detail }) {
  const { id, kind, state, trials } = evaluation;
  return (
    <>
      {kind === "chats" && trials.done > 0 && (
        <Button variant="outline" asChild>
          <Link to={to.newChatReport(id)}>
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
              good. Saved reports stay as they are.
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
