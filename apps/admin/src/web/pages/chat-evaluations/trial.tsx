import { useParams } from "react-router";
import type { ChatTrialDetail } from "@af/admin-api";
import { CostOf } from "@/components/cost";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Intro, Nothing, Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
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
import { formatDuration, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { modelName } from "@af/core/model-name";
import { useAreaName } from "./areas";
import { Afterwards, Conversation, Text } from "./conversation";
import { GradeCard } from "./grade";
import { TryLinks } from "./try-links";

type Detail = Json<ChatTrialDetail>;

export function ChatTrialPage() {
  const { id = "" } = useParams();
  const query = useApi<ChatTrialDetail>(
    `/chat-evaluations/trials/${id}`,
    {},
    {
      every: (last) => (last?.status === "queued" || last?.status === "running" ? LIVE_MS : false),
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
        {(trial) => <Trial trial={trial} />}
      </Loaded>
    </Page>
  );
}

function Trial({ trial }: { trial: Detail }) {
  const { id, evaluation, test, status, reason, errors, evidence, expected, recast } = trial;
  const { startedAt, seconds, messages, tokens, siblings } = trial;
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
      <Requirements trial={trial} />
      {evidence ? (
        <>
          <Conversation evidence={evidence} topics={test.topics} />
          <Afterwards evidence={evidence} />
        </>
      ) : (
        status === "done" &&
        !expected && (
          <Panel>
            <Nothing>It broke before there was a conversation.</Nothing>
          </Panel>
        )
      )}
    </>
  );
}

/** What somebody has to look at comes first. */
const ORDER = ["missed", "unclear", "met"];

/** What had to hold: what the test saw by itself, and what the judge had to say. */
function Requirements({ trial: { expected, ...trial } }: { trial: Detail }) {
  const grades = trial.grades.toSorted(
    (a, b) => ORDER.indexOf(a.ruling ?? a.verdict) - ORDER.indexOf(b.ruling ?? b.verdict),
  );
  const checks = trial.checks.toSorted(
    (a, b) => Number(a.problem === null) - Number(b.problem === null),
  );
  return (
    <>
      {grades.length > 0 && (
        <Section
          title={expected ? "What the judge said" : "What the judge graded"}
          description={!expected && "What a person says counts in place of the judge’s grade."}
        >
          <Panel>
            <ul className="divide-y">
              {grades.map(({ guide, ...grade }) => (
                <GradeCard key={grade.id} grade={grade} guide={guide} known={!!expected} />
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {checks.length > 0 && (
        <Section title={grades.length ? "What the test saw by itself" : "What had to hold"}>
          <Panel>
            <ul className="divide-y">
              {checks.map(({ text, problem, strict }) => {
                const word = VERDICTS[problem === null ? "met" : "missed"];
                return (
                  <li key={text} className="grid gap-1 px-4 py-2.5">
                    <State word={word}>
                      <span className="sr-only">{word.label}: </span>
                      {text}
                      {strict && <span className="text-muted-foreground">, each time</span>}
                    </State>
                    {problem !== null && (
                      <p className="max-w-3xl pl-5.5 text-muted-foreground [overflow-wrap:anywhere]">
                        {problem}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Panel>
        </Section>
      )}
    </>
  );
}
