/** Tables whose cells are the darker the more they stand for. */

import { useState, type KeyboardEvent } from "react";
import type { Adoption, Usage } from "@af/admin-api";
import { ChartPanel } from "@/components/chart-panel";
import { Nothing, Panel } from "@/components/page";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { count, formatDay, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Any use at all has to show, so the lightest shade is well apart from none. */
const shade = (share: number, most = 100) =>
  share > 0
    ? `color-mix(in oklab, var(--chart-1) ${Math.round(12 + share * (most - 12))}%, var(--card))`
    : "var(--muted)";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const clock = (hour: number) => `${String(hour % 24).padStart(2, "0")}:00`;

/** At which hours of the week people use the chats. */
export function HourMap({ hours }: { hours: Usage["hours"] }) {
  /** Counts the cells from Monday at midnight on. */
  const [active, setActive] = useState<number>();
  const turns = new Map(
    hours.map(({ weekday, hour, turns }) => [(weekday - 1) * 24 + hour, turns]),
  );
  const most = Math.max(1, ...turns.values());
  const says = (cell: number) =>
    `${WEEKDAYS[Math.floor(cell / 24)]}, ${clock(cell % 24)} to ${clock((cell % 24) + 1)}: ${count(turns.get(cell) ?? 0, "turn")}`;
  const busiest = [...turns].reduce((best, one) => (one[1] > best[1] ? one : best), [0, 0]);

  function move(event: KeyboardEvent) {
    if (event.key === "Escape") setActive(undefined);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -24, ArrowDown: 24 }[event.key];
    if (!step) return;
    event.preventDefault();
    setActive((at) => {
      const next = at === undefined ? busiest[0] : at + step;
      return next < 0 || next >= 7 * 24 ? at : next;
    });
  }

  return (
    <ChartPanel
      title="When people use them"
      description="Turns by the hour in which they ended, where you are."
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>Hour</Column>
              {WEEKDAYS.map((day) => (
                <Column key={day} className={NUMBER}>
                  {day.slice(0, 3)}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {HOURS.map((hour) => (
              <Row key={hour}>
                <Cell>{clock(hour)}</Cell>
                {WEEKDAYS.map((day, index) => (
                  <Cell key={day} className={NUMBER}>
                    {formatNumber(turns.get(index * 24 + hour) ?? 0)}
                  </Cell>
                ))}
              </Row>
            ))}
          </Body>
        </Table>
      )}
    >
      {(heading) => (
        <div
          role="group"
          aria-labelledby={heading}
          aria-roledescription="chart"
          tabIndex={0}
          onKeyDown={move}
          onBlur={() => setActive(undefined)}
          onPointerLeave={() => setActive(undefined)}
          className="grid grid-cols-[auto_repeat(24,minmax(0,1fr))] gap-0.5 text-[0.8125rem] text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {WEEKDAYS.map((day, weekday) => [
            <span key={day} aria-hidden="true" className="pr-2 leading-5">
              {day.slice(0, 3)}
            </span>,
            ...HOURS.map((hour) => {
              const cell = weekday * 24 + hour;
              return (
                <span
                  key={cell}
                  aria-hidden="true"
                  onPointerEnter={() => setActive(cell)}
                  onPointerDown={() => setActive(cell)}
                  className={cn("h-5", cell === active && "ring-2 ring-foreground")}
                  style={{ backgroundColor: shade((turns.get(cell) ?? 0) / most) }}
                />
              );
            }),
          ])}
          <span />
          {[0, 6, 12, 18].map((hour) => (
            <span key={hour} aria-hidden="true" className="col-span-6 pt-1">
              {clock(hour)}
            </span>
          ))}
          <span role="status" className="col-span-full pt-1">
            {active === undefined
              ? `Most on ${says(busiest[0]).replace(":00:", ":00,")}`
              : says(active)}
          </span>
        </div>
      )}
    </ChartPanel>
  );
}

/** How many of those who began in a week are still there in the weeks after it. */
export function Cohorts({ cohorts }: { cohorts: Json<Adoption>["cohorts"] }) {
  const some = cohorts.filter(({ people }) => people);
  return (
    <Panel>
      <div className="grid gap-0.5 border-b px-4 py-2.5">
        <h2 id="cohorts" className="text-sm font-medium">
          How many come back
        </h2>
        <p className="text-muted-foreground">
          Of the people who started their first chat in a week, how many used the chats in the weeks
          after it. The last eight weeks, whatever time is chosen above. The current week is not
          over.
        </p>
      </div>
      {some.length ? (
        <Table aria-labelledby="cohorts">
          <Head>
            <Row>
              <Column>First chat in the week of</Column>
              <Column className={NUMBER}>People</Column>
              {cohorts.slice(1).map((_, index) => (
                <Column key={index} className={cn(NUMBER, "font-normal")}>
                  {index ? `+${index + 1}` : "Week +1"}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {some.map(({ start, people, active }) => (
              <Row key={start}>
                <Cell className="whitespace-nowrap">{formatDay(start)}</Cell>
                <Cell className={NUMBER}>{formatNumber(people)}</Cell>
                {cohorts.slice(1).map((_, index) => {
                  const back = active[index + 1];
                  return (
                    <Cell key={index} className={cn(NUMBER, "p-0.5 first:pl-0.5")}>
                      {back !== undefined && (
                        <span
                          title={`${formatNumber(back)} of ${formatNumber(people)}`}
                          className="block px-2 py-2"
                          // Its number has to be readable on it.
                          style={{ backgroundColor: shade(back / people, 40) }}
                        >
                          {Math.round((back / people) * 100)}%
                        </span>
                      )}
                    </Cell>
                  );
                })}
              </Row>
            ))}
          </Body>
        </Table>
      ) : (
        <Nothing>Nobody started their first chat in the last eight weeks.</Nothing>
      )}
    </Panel>
  );
}
