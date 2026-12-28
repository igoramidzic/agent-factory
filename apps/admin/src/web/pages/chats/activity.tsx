import { useInfiniteQuery } from "@tanstack/react-query";
import type { ActiveChat, EndedTurn, Failures, Spread, TurnOutcome } from "@af/admin-api";
import { Model, Person } from "@/components/chat-bits";
import { Choice } from "@/components/filters";
import { Loaded, LoadError } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago, Running } from "@/components/time";
import { Button } from "@/components/ui/button";
import { get, LIVE_MS, useApi, type Json } from "@/lib/api";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { CHAT_WORDS, COMMAND_FAILURES, DOING, FAILURES, TURN_WORDS } from "@/lib/words";

const DAYS = [
  { value: "1", label: "24 hours" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
];
const WEEK = "7";

/** What the chats' service does now, and what went wrong with it lately. */
export function ActivityPage() {
  const active = useApi<ActiveChat[]>("/chats/active", {}, { every: LIVE_MS });
  return (
    <Page title="Activity">
      <PageHeader
        title="Activity"
        description="What the chats of Agent Factory do right now, and what went wrong lately. Chats are private: this shows who, when and how it went, and never what was asked, answered or named."
      />
      <OfArea area="chats">
        <Loaded query={active}>{(chats) => <Now chats={chats} />}</Loaded>
        <Lately />
        <Turns />
      </OfArea>
    </Page>
  );
}

function Now({ chats }: { chats: Json<ActiveChat>[] }) {
  return (
    <Section
      title={
        <>
          Right now{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            {formatNumber(chats.length)}
          </span>
        </>
      }
      description="Chats that work on something or wait for a place."
    >
      <Panel>
        {chats.length ? (
          <Table>
            <Head>
              <Row>
                <Column>State</Column>
                <Column>Who</Column>
                <Column className="max-md:hidden">What</Column>
                <Column className="max-lg:hidden">Model</Column>
                <Column className={NUMBER}>For</Column>
              </Row>
            </Head>
            <Body>
              {chats.map((chat) => (
                <Row key={chat.id}>
                  <Cell>
                    <State word={CHAT_WORDS[chat.state]} />
                  </Cell>
                  <Cell>
                    <Person {...chat} />
                    <p className="text-muted-foreground md:hidden">{DOING[chat.doing]}</p>
                    {chat.restarts > 1 && (
                      <p className="text-muted-foreground">
                        begun {count(chat.restarts, "time")}, because its process went away
                      </p>
                    )}
                  </Cell>
                  <Cell className="max-md:hidden">{DOING[chat.doing]}</Cell>
                  <Cell className="max-lg:hidden">
                    <Model model={chat.model} />
                  </Cell>
                  <Cell className={`${NUMBER} whitespace-nowrap`}>
                    {chat.since && <Running since={chat.since} />}
                  </Cell>
                </Row>
              ))}
            </Body>
          </Table>
        ) : (
          <Nothing>No chat is doing anything at the moment.</Nothing>
        )}
      </Panel>
    </Section>
  );
}

function Lately() {
  const filters = useFilters();
  const days = filters.get("days") ?? WEEK;
  const query = useApi<Failures>("/chats/failures", { days }, { every: 30_000 });
  return (
    <Section
      title="Lately"
      actions={
        <Choice filters={filters} name="days" label="How far back" options={DAYS} standard={WEEK} />
      }
    >
      <Loaded query={query}>{(data) => <Health data={data} />}</Loaded>
    </Section>
  );
}

const time = (milliseconds: number | null) =>
  milliseconds === null ? "–" : formatDuration(milliseconds);
const mostly = ({ most }: Spread) => (most === null ? undefined : `19 of 20 within ${time(most)}`);

function Health({ data }: { data: Json<Failures> }) {
  const { answered, stopped, failed, reasons, speed, commands, pushes } = data;
  const ended = answered + failed;
  return (
    <>
      <Stats>
        <Stat
          label="Answers"
          value={formatShort(answered)}
          hint={
            stopped
              ? `${formatShort(stopped)} ${stopped === 1 ? "was" : "were"} stopped`
              : undefined
          }
        />
        <Stat
          label="Failed"
          value={formatShort(failed)}
          hint={ended ? `${formatShare(failed, ended)} of all that ended` : undefined}
        />
        <Stat label="First words after" value={time(speed.first.half)} hint={mostly(speed.first)} />
        <Stat
          label="Whole answer after"
          value={time(speed.total.half)}
          hint={mostly(speed.total)}
        />
        <Stat
          label="Waited for a place"
          value={time(speed.queue.half)}
          hint={mostly(speed.queue)}
        />
      </Stats>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
        <Causes
          title="Why answers failed"
          none="No answer failed in this time."
          rows={reasons.map(({ kind, count: times, people, lastAt }) => ({
            ...FAILURES[kind],
            count: times,
            more: (
              <>
                {count(people, "person", "people")}, last <Ago at={lastAt} />
              </>
            ),
          }))}
        />
        <Causes
          title="Commands that could not run"
          none={
            commands.count
              ? commands.count === 1
                ? "The one command could run."
                : `All ${formatNumber(commands.count)} commands could run.`
              : "No chat ran a command in this time."
          }
          rows={commands.failures.map(({ failure, count }) => ({
            ...(COMMAND_FAILURES[failure] ?? { label: failure, text: "" }),
            count,
          }))}
          below={
            commands.count > 0 && (
              <>
                {count(commands.count, "command")} in all. Half of them started within{" "}
                {time(commands.wait.half)}, and 19 of 20 within {time(commands.wait.most)}.
              </>
            )
          }
        />
      </div>
      {(pushes.published > 0 || pushes.blocked > 0 || pushes.uncertain > 0) && (
        <p className="text-muted-foreground">
          Chats pushed {count(pushes.published, "change")} to code hosts.{" "}
          {pushes.blocked > 0 &&
            `${formatNumber(pushes.blocked)} ${pushes.blocked === 1 ? "was" : "were"} refused by the host or by the write policy. `}
          {pushes.uncertain > 0 &&
            `Of ${formatNumber(pushes.uncertain)} nobody knows whether ${pushes.uncertain === 1 ? "it" : "they"} arrived.`}
        </p>
      )}
    </>
  );
}

function Causes({
  title,
  none,
  rows,
  below,
}: {
  title: string;
  none: string;
  rows: { label: string; text: string; count: number; more?: React.ReactNode }[];
  below?: React.ReactNode;
}) {
  return (
    <Panel>
      <h3 className="border-b px-4 py-2.5 font-medium">{title}</h3>
      {rows.length ? (
        <ul className="divide-y">
          {rows.map(({ label, text, count, more }) => (
            <li key={label} className="flex items-baseline gap-4 px-4 py-2.5">
              <span className="w-10 shrink-0 text-right font-medium tabular-nums">
                {formatNumber(count)}
              </span>
              <span className="grid min-w-0 gap-0.5">
                <span>{label}</span>
                <span className="text-muted-foreground">{text}</span>
                {more && <span className="text-muted-foreground">{more}</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{none}</Nothing>
      )}
      {below && rows.length > 0 && (
        <p className="border-t px-4 py-2.5 text-muted-foreground">{below}</p>
      )}
    </Panel>
  );
}

const OUTCOMES: { value: TurnOutcome | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "stopped", label: "Stopped" },
];

/** The latest turns. New ones come in at the top, so older ones are added below. */
function Turns() {
  const filters = useFilters();
  const person = filters.get("person");
  const outcome = filters.get("outcome");
  const query = useInfiniteQuery({
    queryKey: ["/chats/turns", outcome, person],
    queryFn: ({ pageParam, signal }) =>
      get<{ rows: EndedTurn[]; next: string | null }>(
        "/chats/turns",
        { outcome, person, before: pageParam },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ next }) => next ?? undefined,
    refetchInterval: ({ state: { data } }) => ((data?.pages.length ?? 0) > 1 ? false : 15_000),
  });
  const rows = query.data?.pages.flatMap(({ rows }) => rows);
  const who = person && rows?.[0]?.person;
  return (
    <Section
      title={who ? `Latest answers for ${who}` : "Latest answers"}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {person && (
            <Button variant="outline" onClick={() => filters.set({ person: undefined })}>
              Show everybody
            </Button>
          )}
          <Choice filters={filters} name="outcome" label="Which answers" options={OUTCOMES} />
        </div>
      }
    >
      {query.error && !rows ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : (
        rows && (
          <Panel>
            {rows.length ? (
              <Table>
                <Head>
                  <Row>
                    <Column>When</Column>
                    <Column>Who</Column>
                    <Column>How it went</Column>
                    <Column className="max-lg:hidden">Model</Column>
                    <Column className={`${NUMBER} max-md:hidden`}>Took</Column>
                    <Column className={`${NUMBER} max-lg:hidden`}>Tokens read</Column>
                    <Column className={`${NUMBER} max-lg:hidden`}>Written</Column>
                  </Row>
                </Head>
                <Body>
                  {rows.map((turn) => (
                    <Row key={turn.seq}>
                      <Cell className="whitespace-nowrap text-muted-foreground">
                        <Ago at={turn.at} />
                      </Cell>
                      <Cell>
                        <Person {...turn} />
                      </Cell>
                      <Cell>
                        <State word={TURN_WORDS[turn.outcome]} />
                        {turn.failure && (
                          <div className="text-muted-foreground">
                            <p title={FAILURES[turn.failure].text}>
                              {FAILURES[turn.failure].label}
                            </p>
                            {/* The log of the service names it as well. */}
                            <p className="[overflow-wrap:anywhere] max-md:hidden">
                              Chat {turn.chat}
                            </p>
                          </div>
                        )}
                      </Cell>
                      <Cell className="max-lg:hidden">
                        <Model model={turn.model} />
                      </Cell>
                      <Cell className={`${NUMBER} whitespace-nowrap max-md:hidden`}>
                        {turn.milliseconds !== null && formatDuration(turn.milliseconds)}
                      </Cell>
                      <Cell className={`${NUMBER} max-lg:hidden`}>
                        {turn.tokens && (
                          <span
                            title={`${formatNumber(turn.tokens.input)}, of which ${formatNumber(turn.tokens.cached)} came from the cache`}
                          >
                            {formatShort(turn.tokens.input)}
                          </span>
                        )}
                      </Cell>
                      <Cell className={`${NUMBER} max-lg:hidden`}>
                        {turn.tokens && formatShort(turn.tokens.output)}
                      </Cell>
                    </Row>
                  ))}
                </Body>
              </Table>
            ) : (
              <Nothing>
                {outcome || person
                  ? "No answer fits these filters."
                  : "No chat has had an answer yet."}
              </Nothing>
            )}
            {query.hasNextPage && (
              <div className="border-t px-4 py-2">
                <Button
                  variant="link"
                  className="px-0"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {query.isFetchingNextPage ? "Loading…" : "Show older ones"}
                </Button>
              </div>
            )}
          </Panel>
        )
      )}
    </Section>
  );
}
