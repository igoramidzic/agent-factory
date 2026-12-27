import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { Usage, UsageCounts, UsageDay } from "../../../server/chats";
import { Bars, ShareBar, type Part } from "@/components/bars";
import { Model } from "@/components/chat-bits";
import { Choice, FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { address, useApi, type Json } from "@/lib/api";
import { count, formatDay, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { ZONE } from "@/lib/zone";

const DAYS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];
const MONTH = "30";
/** So many rows of a ranking show at first. */
const FIRST = 10;

type Day = Json<UsageDay>;

/** How much the chats are used, by whom and with what. */
export function UsagePage() {
  const filters = useFilters();
  const days = filters.get("days") ?? MONTH;
  const query = useApi<Usage>("/chats/usage", { days, zone: ZONE });
  return (
    <Page title="Usage">
      <PageHeader
        title="Usage"
        description="How much people use the chats, and how many tokens that takes. A turn is one message of a person and all that the agent does for it."
      />
      <OfArea area="chats">
        <FilterRow>
          <Choice
            filters={filters}
            name="days"
            label="How far back"
            options={DAYS}
            standard={MONTH}
          />
        </FilterRow>
        <Loaded query={query}>
          {(usage) =>
            usage.totals.turns ? (
              <All usage={usage} />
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

const answered = ({ turns, failed, stopped }: Day) => turns - failed - stopped;

const TURNS: Part<Day>[] = [
  { label: "Answered", value: answered, className: "bg-chart-1" },
  { label: "Stopped", value: ({ stopped }) => stopped, className: "bg-chart-3" },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];
/** The dearest ones are the darkest. */
const TOKENS: Part<Day>[] = [
  { label: "Written", value: ({ output }) => output, className: "bg-chart-1" },
  { label: "Read", value: ({ input, cached }) => input - cached, className: "bg-chart-2" },
  { label: "Read from the cache", value: ({ cached }) => cached, className: "bg-chart-3" },
];

const day = {
  name: ({ day }: Day) => formatDay(day, { weekday: "short", year: "numeric" }),
  mark: ({ day }: Day) => formatDay(day),
};

function All({ usage: { days, totals, people, models, side, ratings } }: { usage: Json<Usage> }) {
  const { turns, input, cached, output } = totals;
  const rated = ratings.good + ratings.bad;
  return (
    <>
      <Stats>
        <Stat
          label="People"
          value={formatNumber(totals.people)}
          hint={`of ${formatNumber(totals.everybody)} with an account`}
        />
        <Stat
          label="Chats"
          value={formatShort(totals.chats)}
          hint={
            (totals.newChats === totals.chats ? "all" : formatShort(totals.newChats)) +
            " started in this time"
          }
        />
        <Stat
          label="Turns"
          value={formatShort(turns)}
          hint={`${formatShare(totals.failed, turns)} failed`}
        />
        <Stat
          label="Tokens"
          value={formatShort(input + output)}
          hint={`${formatShare(cached, input)} of the reading from the cache`}
        />
        <Stat
          label="Thumbs up"
          value={rated ? formatShare(ratings.good, rated) : "–"}
          hint={
            rated
              ? `${formatNumber(ratings.good)} up, ${formatNumber(ratings.bad)} down`
              : "No ratings yet"
          }
        />
      </Stats>
      <Bars
        title="Turns by day"
        rows={days}
        parts={TURNS}
        {...day}
        more={[{ label: "People", value: ({ people }) => formatNumber(people) }]}
      />
      <Bars
        title="Tokens by day"
        description="Tokens that the provider kept in its cache cost least, and written ones most."
        rows={days}
        parts={TOKENS}
        {...day}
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
