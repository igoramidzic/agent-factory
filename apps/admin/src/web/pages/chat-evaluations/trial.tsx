import { useLayoutEffect, useMemo, useRef } from "react";
import { useNavigate, useParams } from "react-router";
import type { ChatTrialDetail } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { CostOf } from "@/components/evaluations/cost";
import { Fact, Facts } from "@/components/facts";
import { LinkTabs } from "@/components/link-tabs";
import { Loaded } from "@/components/loaded";
import { Actions, Intro, Nothing, Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { LIVE_MS, useApi } from "@/lib/api";
import { seenAt } from "@/lib/chat-evaluations/moments";
import { chatTitleOf, rolesText, subjectOf } from "@/lib/chat-evaluations/names";
import { finderIn, remarksOf } from "@/lib/chat-evaluations/quotes";
import { ratedOf, type Rated } from "@/lib/chat-evaluations/rated";
import { costParts, usedBy } from "@/lib/chat-evaluations/use";
import { CHAT_OBSTACLES, tryWord, VERDICTS } from "@/lib/chat-evaluations/words";
import { useFilters } from "@/lib/filters";
import { formatDuration, formatNumber } from "@/lib/format";
import { to, type ChatTrialTab } from "@/lib/links";
import { Afterwards, Text } from "./afterwards";
import { useAreaName } from "./areas";
import { Cast } from "./cast";
import { Conversation } from "./conversation";
import { useFollow, useShown } from "./follow";
import { Grades } from "./grades";
import type { Shown, Trial } from "./trial-parts";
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
        {(trial) => <TrialParts key={trial.id} trial={trial} />}
      </Loaded>
    </Page>
  );
}

/** The chat has a page of its own, and so have its grades. What is known about it comes last. */
function TrialParts({ trial }: { trial: Trial }) {
  const { id, test, status, reason, errors, evidence, expected, siblings, moments } = trial;
  const { get } = useFilters();
  const navigate = useNavigate();
  const { shown, show } = useShown();
  const rated = useMemo(() => ratedOf(trial), [trial]);
  const find = useMemo(() => finderIn(moments), [moments]);
  const waits = status === "queued" || status === "running";
  const unclear = siblings.find((one) => one.id === id)?.unclear ?? 0;

  const isGraded = rated.length > 0 || trial.checks.length > 0;
  const tabs: { value: ChatTrialTab; label: string }[] = [
    ...(waits || moments.length > 0 ? [{ value: "chat" as const, label: "Chat" }] : []),
    ...(isGraded ? [{ value: "grades" as const, label: "Grades" }] : []),
    { value: "details", label: "Details" },
  ];
  const has = (tab: string | undefined) => tabs.find(({ value }) => value === tab)?.value;
  // Where the grade of a chat is known, what the judge says is what one comes for.
  const tab = has(get("tab")) ?? (expected && has("grades")) ?? tabs[0]!.value;

  const top = useRef<HTMLDivElement>(null);
  const before = useRef(tab);
  useLayoutEffect(() => {
    if (before.current === tab) return;
    before.current = tab;
    const page = top.current?.closest("main");
    if (page) page.scrollTop = 0;
  }, [tab]);

  /** Leads to a place, on whichever of the pages it is. */
  const goTo = (next: Shown, on: ChatTrialTab) => {
    show(next);
    if (on !== tab) void navigate(to.chatTrial(id, on));
  };
  const goToMoment = (moment: string) => {
    const look = moments.find((one) => one.id === moment);
    if (look?.kind === "look") return goTo({ id: look.requirement }, "grades");
    const seen = seenAt(moments, moment);
    if (seen) goTo({ id: seen }, "chat");
  };

  return (
    <>
      <Actions>
        <State word={tryWord({ ...trial, unclear })} />
        {siblings.length > 1 && (
          <TryLinks title={test.title} tries={siblings} current={id} tab={tab} />
        )}
      </Actions>
      {status === "failed" && reason && <p className="max-w-3xl">{CHAT_OBSTACLES[reason]}</p>}
      {errors.length > 0 && (
        <Section title="What broke">
          <Panel className="grid gap-2 border-l-2 border-negative p-4 max-md:[border-inline:0]">
            {errors.map((error) => (
              <Text key={error}>{error}</Text>
            ))}
          </Panel>
        </Section>
      )}
      {!evidence && status === "done" && !expected && (
        <Panel>
          <Nothing>It broke before there was a conversation.</Nothing>
        </Panel>
      )}
      <div ref={top} className="contents">
        {tabs.length > 1 && (
          <LinkTabs
            label="What to see of this chat"
            className="z-10 bg-background lg:sticky lg:top-11"
            value={tab}
            tabs={tabs.map((one) => ({ ...one, to: to.chatTrial(id, one.value) }))}
          />
        )}
      </div>
      {tab === "chat" && (
        <Chat
          trial={trial}
          rated={rated}
          find={find}
          shown={shown}
          grades={isGraded ? to.chatTrial(id, "grades") : null}
          onGo={(next) => goTo(next, "grades")}
        />
      )}
      {tab === "grades" && (
        <>
          {expected && <About trial={trial} />}
          <Grades
            trial={trial}
            rated={rated}
            shown={shown}
            find={find}
            onGo={(next) => goTo(next, "chat")}
          />
        </>
      )}
      {tab === "details" && <Details trial={trial} rated={rated} onGo={goToMoment} />}
    </>
  );
}

function Chat({
  trial,
  rated,
  find,
  shown,
  grades,
  onGo,
}: {
  trial: Trial;
  rated: Rated[];
  find: (quote: string) => string | null;
  shown: Shown | null;
  grades: string | null;
  onGo: (shown: Shown) => void;
}) {
  const { moments, status } = trial;
  const remarks = useMemo(() => remarksOf(rated, find), [rated, find]);
  const end = useRef<HTMLDivElement>(null);
  // Once it is graded, nothing is added to the chat itself any more.
  const judging = moments.some(
    (one) => one.kind === "look" || (one.kind === "person" && one.leaves),
  );
  const grows = status === "running" && moments.length > 0 && !judging;
  const waits = status === "queued" || status === "running";
  // Whoever was led to a place in it wants to stay there.
  const { follows, follow } = useFollow(end, {
    grows,
    news: moments,
    starts: waits && !judging && !shown,
  });
  if (status === "queued")
    return (
      <Panel>
        <Nothing>It has not begun yet. You will see the chat here once it does.</Nothing>
      </Panel>
    );
  return (
    <Conversation
      trial={trial}
      rated={rated}
      remarks={remarks}
      shown={shown}
      end={end}
      follow={grows && !follows ? follow : null}
      grades={grades}
      onGo={onGo}
    />
  );
}

/** Which models take part. */
function About({ trial: { evaluation, test, expected } }: { trial: Trial }) {
  const roles = test.long && rolesText(evaluation);
  return (
    <Intro>
      {expected
        ? `${modelName(subjectOf(evaluation))} grades a chat whose grade is known. It is: ${VERDICTS[expected].label.toLowerCase()}.`
        : `${modelName(subjectOf(evaluation))} answers.`}
      {roles && ` ${roles}.`}
    </Intro>
  );
}

/** What it took, who was busy when, and what was there afterwards. */
function Details({
  trial,
  rated,
  onGo,
}: {
  trial: Trial;
  rated: Rated[];
  /** Shows a moment, wherever it is. */
  onGo: (id: string) => void;
}) {
  const { evaluation, evidence, status, startedAt, seconds, messages, tokens, recast } = trial;
  const { moments } = trial;
  return (
    <>
      <About trial={trial} />
      {(startedAt || messages > 0) && (
        <Panel className="p-4">
          <Facts>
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
          {recast > 0 && (
            <p className="mt-4 max-w-3xl text-muted-foreground">
              It was held {recast === 1 ? "once" : `${formatNumber(recast)} times`} before, and the
              person did not keep to the brief. This is the one that counts.
            </p>
          )}
        </Panel>
      )}
      {(status === "running" || moments.length > 0) && (
        <Cast trial={trial} rated={rated} onGo={onGo} />
      )}
      {evidence && <Afterwards evidence={evidence} />}
    </>
  );
}
