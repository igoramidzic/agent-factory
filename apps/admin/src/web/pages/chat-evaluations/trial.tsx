import { useMemo, useRef } from "react";
import { useParams } from "react-router";
import type { ChatTrialDetail } from "@af/admin-api";
import { CostOf } from "@/components/cost";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Intro, Nothing, Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { LIVE_MS, useApi } from "@/lib/api";
import {
  CHAT_OBSTACLES,
  chatTitleOf,
  costParts,
  rolesText,
  subjectOf,
  tryWord,
  usedBy,
  VERDICTS,
} from "@/lib/chat-evaluations";
import { finderIn, ratedOf, remarksOf } from "@/lib/chat-story";
import { formatDuration, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { to } from "@/lib/links";
import { modelName } from "@af/core/model-name";
import { useAreaName } from "./areas";
import { Afterwards, Text } from "./afterwards";
import { Cast } from "./cast";
import { Conversation } from "./conversation";
import { useFollow, useShown } from "./follow";
import { Grades } from "./grades";
import { placeOf, type Trial } from "./trial-parts";
import { TryLinks } from "./try-links";

/** Somebody watches as it goes on. A chat is small enough to be read whole each time. */
const WATCHED_MS = 1500;

export function ChatTrialPage() {
  const { id = "" } = useParams();
  const query = useApi<ChatTrialDetail>(
    `/chat-evaluations/trials/${id}`,
    {},
    {
      every: (last) =>
        last?.status === "running" ? WATCHED_MS : last?.status === "queued" && LIVE_MS,
      keep: false,
    },
  );
  const evaluation = query.data?.evaluation;
  const area = query.data?.test.area;
  const { nameOf } = useAreaName();
  return (
    <Page
      title={query.data?.test.title ?? "A test chat"}
      within={
        evaluation && [
          { label: chatTitleOf(evaluation), to: to.chatEvaluation(evaluation.id) },
          ...(area && evaluation.kind === "chats"
            ? [{ label: nameOf(area), to: to.chatArea(evaluation.id, area) }]
            : []),
        ]
      }
    >
      <Loaded query={query} single>
        {(trial) => <TrialParts trial={trial} />}
      </Loaded>
    </Page>
  );
}

function TrialParts({ trial }: { trial: Trial }) {
  const { id, evaluation, test, status, reason, errors, evidence, expected, recast } = trial;
  const { startedAt, seconds, messages, tokens, siblings, moments } = trial;
  const waits = status === "queued" || status === "running";
  const unclear = siblings.find((one) => one.id === id)?.unclear ?? 0;
  const roles = test.long && rolesText(evaluation);
  return (
    <>
      <Intro>
        {expected
          ? `${modelName(subjectOf(evaluation))} grades a chat whose grade is known. It is: ${VERDICTS[expected].label.toLowerCase()}.`
          : `${modelName(subjectOf(evaluation))} answers.`}
        {roles && ` ${roles}.`}
      </Intro>
      <Panel className="p-4">
        <Facts>
          <Fact label="Result">
            <State word={tryWord({ ...trial, unclear })} />
          </Fact>
          <Fact label="Tries">
            <TryLinks title={test.title} tries={siblings} current={id} />
          </Fact>
          {messages > 0 && <Fact label="Messages">{formatNumber(messages)}</Fact>}
          {startedAt && (
            <Fact label="Started">
              <Ago at={startedAt} />
            </Fact>
          )}
          {seconds !== null && <Fact label="Time">{formatDuration(1000 * seconds)}</Fact>}
          {usedBy(tokens) > 0 && (
            <Fact label="Cost">
              <CostOf parts={costParts(evaluation, tokens)} />
            </Fact>
          )}
        </Facts>
        {status === "failed" && reason && (
          <p className="mt-4 max-w-3xl">{CHAT_OBSTACLES[reason]}</p>
        )}
        {recast > 0 && (
          <p className="mt-4 max-w-3xl text-muted-foreground">
            It was held {recast === 1 ? "once" : `${formatNumber(recast)} times`} before, and the
            person did not keep to the brief. This is the one that counts.
          </p>
        )}
      </Panel>
      {errors.length > 0 && (
        <Section title="What broke">
          <Panel className="grid gap-2 border-l-2 border-negative p-4 max-md:[border-inline:0]">
            {errors.map((error) => (
              <Text key={error}>{error}</Text>
            ))}
          </Panel>
        </Section>
      )}
      {waits || moments.length > 0 ? (
        <Watched trial={trial} />
      ) : (
        <Grades
          trial={trial}
          rated={ratedOf(trial)}
          shown={null}
          find={() => null}
          onGo={() => {}}
        />
      )}
      {evidence && <Afterwards evidence={evidence} />}
      {!evidence && status === "done" && !expected && (
        <Panel>
          <Nothing>It broke before there was a conversation.</Nothing>
        </Panel>
      )}
    </>
  );
}

/** The chat with those who take part in it, and beside it what the judge makes of it. */
function Watched({ trial }: { trial: Trial }) {
  const { moments, status, grades } = trial;
  const rated = useMemo(() => ratedOf(trial), [trial]);
  const find = useMemo(() => finderIn(moments), [moments]);
  const remarks = useMemo(() => remarksOf(rated, find), [rated, find]);
  const { shown, show } = useShown();
  const end = useRef<HTMLDivElement>(null);
  // Once it is graded, nothing is added to the chat itself any more.
  const judging = moments.some(
    (one) => one.kind === "look" || (one.kind === "person" && one.leaves),
  );
  const grows = status === "running" && moments.length > 0 && !judging;
  const { follows, follow } = useFollow(end, { grows, news: moments });
  /** Some moments have no place of their own, such as a request that only led to calls. */
  const goTo = (id: string) => {
    const index = moments.findIndex((moment) => moment.id === id);
    const moment = moments[index];
    if (moment?.kind === "look") return show({ id: moment.requirement });
    const seen = moments.slice(index).find((one) => document.getElementById(placeOf(one.id)));
    if (seen) show({ id: seen.id });
  };
  const beside = rated.length > 0 || trial.checks.length > 0;
  const judged =
    grades.length > 0 || trial.checks.length > 0 || rated.some(({ verdict }) => verdict);
  return (
    <>
      {status !== "queued" && <Cast trial={trial} rated={rated} onGo={goTo} />}
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] items-start gap-6",
          beside && "xl:grid-cols-[minmax(0,1fr)_22rem]",
        )}
      >
        {status !== "queued" && (
          <Conversation
            trial={trial}
            remarks={remarks}
            shown={shown}
            end={end}
            follow={grows && !follows ? follow : null}
            onGo={show}
          />
        )}
        {beside && (
          <div
            className={cn(
              "grid grid-cols-[minmax(0,1fr)] gap-6 xl:sticky xl:top-17 xl:max-h-[calc(100dvh-6rem)] xl:overflow-y-auto xl:p-px",
              // Where there is one column, what came out stands before what led to it.
              judged && "max-xl:order-first",
            )}
          >
            <Grades trial={trial} rated={rated} shown={shown} find={find} onGo={show} />
          </div>
        )}
      </div>
    </>
  );
}
