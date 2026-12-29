import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { Adoption, Ratings, Usage, UsageCounts, UsagePeriod } from "@af/admin-api";
import { Bars, ShareBar, type Part } from "@/components/bars";
import { Breakdown } from "@/components/breakdown";
import { Change, ShareChange } from "@/components/change";
import { Model } from "@/components/chat-bits";
import { Choice, FilterRow } from "@/components/filters";
import { Cohorts, HourMap } from "@/components/heat";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { address, useApi, type Json } from "@/lib/api";
import { count, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { calendar, MONTH, timeOf, TIMES } from "@/lib/periods";
import { COMPLAINTS, FEATURES, STEPS } from "@/lib/words";

/** So many rows of a ranking show at first. */
const FIRST = 10;

type Period = Json<UsagePeriod>;

/** How much the chats are used, by whom, for what, and whether people come back. */
export function UsagePage() {
  const filters = useFilters();
  const time = timeOf(filters, MONTH);
  const query = useApi<Usage>("/chats/usage", time);
  const adoption = useApi<Adoption>("/chats/adoption", time);
  return (
    <Page title="Usage">
      <PageHeader
        title="Usage"
        description="How much people use the chats, for what, and whether they come back. A turn is one message of a person and all that the agent does for it."
      />
      <OfArea area="chats">
        <FilterRow>
          <Choice
            filters={filters}
            name="time"
            label="How far back"
            options={TIMES}
            standard={MONTH}
          />
        </FilterRow>
        <Loaded query={query}>
          {(usage) =>
            usage.totals.turns ? (
              <All usage={usage}>
                <Section title="What people do with them">
                  <Loaded query={adoption}>
                    {(data) => <Work adoption={data} hours={usage.hours} />}
                  </Loaded>
                </Section>
              </All>
            ) : (
              <Panel>
                <Nothing>Nobody used the chats in this time.</Nothing>
              </Panel>
            )
          }
        </Loaded>
      </OfArea>
    </Page>
  );
}

const PEOPLE: Part<Period>[] = [
  {
    label: "Back again",
    value: ({ people, newPeople }) => people - newPeople,
    className: "bg-chart-1",
  },
  { label: "New", value: ({ newPeople }) => newPeople, className: "bg-chart-3" },
];
const TURNS: Part<Period>[] = [
  {
    label: "Answered",
    value: ({ turns, failed, stopped }) => turns - failed - stopped,
    className: "bg-chart-1",
  },
  { label: "Stopped", value: ({ stopped }) => stopped, className: "bg-chart-3" },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];
/** The dearest ones are the darkest. */
const TOKENS: Part<Period>[] = [
  { label: "Written", value: ({ output }) => output, className: "bg-chart-1" },
  { label: "Read", value: ({ input, cached }) => input - cached, className: "bg-chart-2" },
  { label: "Read from the cache", value: ({ cached }) => cached, className: "bg-chart-3" },
];
const RATINGS: Part<Period>[] = [
  { label: "Good", value: ({ ratings }) => ratings.good, className: "bg-chart-1" },
  { label: "Fine", value: ({ ratings }) => ratings.fine, className: "bg-chart-3" },
  { label: "Bad", value: ({ ratings }) => ratings.bad, className: "bg-negative" },
];

const given = ({ good, fine, bad }: Ratings) => good + fine + bad;

function All({ usage, children }: { usage: Json<Usage>; children: ReactNode }) {
  const { unit, periods, totals, before, everybody, people, models, side, reasons } = usage;
  const time = calendar(unit);
  const good = { count: totals.ratings.good, of: given(totals.ratings) };
  const goodBefore = { count: before.ratings.good, of: given(before.ratings) };
  const complaints = Math.max(1, ...reasons.map(({ count }) => count));
  return (
    <>
      <Stats>
        <Stat
          label="People"
          value={formatNumber(totals.people)}
          hint={
            <>
              of {formatNumber(everybody)} with an account, {formatNumber(totals.newPeople)} new
              <Change now={totals.people} before={before.people} />
            </>
          }
        />
        <Stat
          label="Chats"
          value={formatShort(totals.chats)}
          hint={
            <>
              {totals.newChats === totals.chats ? "all" : formatShort(totals.newChats)} started in
              this time
              <Change now={totals.chats} before={before.chats} />
            </>
          }
        />
        <Stat
          label="Turns"
          value={formatShort(totals.turns)}
          hint={
            <>
              {Number((totals.turns / (totals.people || 1)).toFixed(1))} for each person
              <Change now={totals.turns} before={before.turns} />
            </>
          }
        />
        <Stat
          label="Tokens"
          value={formatShort(totals.input + totals.output)}
          hint={
            <>
              {formatShare(totals.cached, totals.input)} of the reading from the cache
              <Change now={totals.input + totals.output} before={before.input + before.output} />
            </>
          }
        />
        <Stat
          label="Rated good"
          value={good.of ? formatShare(good.count, good.of) : "–"}
          hint={
            <>
              {good.of
                ? `${formatNumber(good.count)} of ${count(good.of, "rating")}`
                : "No ratings yet"}
              <ShareChange now={good} before={goodBefore} better="up" />
            </>
          }
        />
      </Stats>
      <Bars
        title="People"
        description="Everybody who had an answer. New are those who started their first chat then."
        rows={periods}
        parts={PEOPLE}
        {...time}
        more={[{ label: "Chats", value: ({ chats }) => formatNumber(chats) }]}
      />
      <Bars title="Turns" rows={periods} parts={TURNS} {...time} />
      {children}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <Bars
          title="What people thought of the answers"
          description={
            good.of
              ? `${formatShare(good.of, totals.turns)} of the turns were rated.`
              : "Nobody rated an answer in this time."
          }
          rows={periods}
          parts={RATINGS}
          {...time}
        />
        <Breakdown
          title="What was not good"
          description="What people chose when they rated an answer fine or bad. They can choose several. What they wrote stays private."
          none="Nobody gave a reason in this time."
          rows={reasons.map(({ reason, count }) => ({
            key: reason,
            label: COMPLAINTS[reason] ?? reason,
            share: count / complaints,
            value: formatNumber(count),
            className: "bg-negative",
          }))}
        />
      </div>
      <Bars
        title="Tokens"
        description="Tokens that the provider kept in its cache cost least, and written ones most."
        rows={periods}
        parts={TOKENS}
        {...time}
        format={formatShort}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <Ranking
          title="By person"
          rows={people.map((person) => ({
            ...person,
            key: person.id,
            label: (
              <Link
                to={address(to.chats, { person: person.id })}
                title={person.email}
                className="[overflow-wrap:anywhere] underline-offset-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
              >
                {person.person || person.email}
              </Link>
            ),
            hint: <Ago at={person.lastAt} />,
          }))}
          below={
            totals.people > people.length &&
            `The first ${formatNumber(people.length)} of ${count(totals.people, "person", "people")}.`
          }
        />
        <Ranking
          title="By model"
          rows={models.map((entry) => ({
            ...entry,
            key: entry.model ?? "",
            label: <Model model={entry.model} />,
            hint: count(entry.people, "person", "people"),
          }))}
          below="A chat counts for the model that it uses now. Default is the one that the service is set to."
        />
      </div>
      {side.answers > 0 && (
        <p className="text-muted-foreground">
          Besides, people asked {count(side.answers, "question")} on the side of their chats, which
          took {formatShort(side.tokens)} tokens. They are not in the numbers above.
        </p>
      )}
    </>
  );
}

function Work({
  adoption: { steps, features, cohorts },
  hours,
}: {
  adoption: Json<Adoption>;
  hours: Usage["hours"];
}) {
  const all = steps[0]!;
  const unused = features.filter(({ chats }) => !chats);
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Breakdown
            title="From a chat to a change"
            description="How far the chats of this time have come. Many are only meant to answer a question."
            rows={steps.map(({ step, chats, people }) => ({
              key: step,
              label: STEPS[step].label,
              hint: STEPS[step].text,
              share: chats / (all.chats || 1),
              value: (
                <>
                  {formatNumber(chats)}
                  <span className="block text-muted-foreground">
                    {step === "used"
                      ? count(people, "person", "people")
                      : formatShare(chats, all.chats)}
                  </span>
                </>
              ),
            }))}
          />
          <HourMap hours={hours} />
        </div>
        <Breakdown
          title="What they use"
          description="The people who used each at least once in a chat of this time."
          rows={features
            .filter(({ chats }) => chats)
            .map(({ feature, people, chats }) => ({
              key: feature,
              label: FEATURES[feature].label,
              hint: FEATURES[feature].text,
              share: people / (all.people || 1),
              value: (
                <>
                  {formatShare(people, all.people)}
                  <span className="block text-muted-foreground">{count(chats, "chat")}</span>
                </>
              ),
            }))}
          none="Nobody used any of them in this time."
          below={
            unused.length > 0 &&
            unused.length < features.length &&
            `Nobody used: ${unused.map(({ feature }) => FEATURES[feature].label).join(", ")}.`
          }
        />
      </div>
      <Cohorts cohorts={cohorts} />
    </>
  );
}

function Ranking({
  title,
  rows,
  below,
}: {
  title: string;
  rows: (UsageCounts & { key: string; label: ReactNode; hint: ReactNode })[];
  below?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const most = Math.max(1, ...rows.map(({ turns }) => turns));
  return (
    <Panel>
      <h2 className="border-b px-4 py-2.5 text-sm font-medium">{title}</h2>
      <Table>
        <Head>
          <Row>
            <Column>
              <span className="sr-only">{title}</span>
            </Column>
            <td className="max-sm:hidden" />
            <Column className={NUMBER}>Turns</Column>
            <Column className={`${NUMBER} max-sm:hidden`}>Failed</Column>
            <Column className={NUMBER}>Tokens</Column>
          </Row>
        </Head>
        <Body>
          {(all ? rows : rows.slice(0, FIRST)).map(
            ({ key, label, hint, turns, failed, input, output }) => (
              <Row key={key}>
                <Cell>
                  {label}
                  <span className="block text-muted-foreground">{hint}</span>
                </Cell>
                <Cell className="w-1/4 pt-4 max-sm:hidden">
                  <ShareBar share={turns / most} />
                </Cell>
                <Cell className={NUMBER}>{formatNumber(turns)}</Cell>
                <Cell className={`${NUMBER} max-sm:hidden`}>{formatShare(failed, turns)}</Cell>
                <Cell className={NUMBER}>{formatShort(input + output)}</Cell>
              </Row>
            ),
          )}
        </Body>
      </Table>
      {rows.length > FIRST && (
        <div className="border-t px-4 py-2">
          <Button variant="link" className="px-0" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${formatNumber(rows.length)}`}
          </Button>
        </div>
      )}
      {below && <p className="border-t px-4 py-2.5 text-muted-foreground">{below}</p>}
    </Panel>
  );
}
