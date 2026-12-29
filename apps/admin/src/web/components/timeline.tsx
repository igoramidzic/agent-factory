import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ChartPanel } from "@/components/chart-panel";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { formatNumber, formatShort } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What a chart shows of each day or week. */
export interface Series<T> {
  label: string;
  /** Null: there was nothing to measure. */
  value: (row: T) => number | null;
  /** Its colour, as a background. */
  className: string;
}

/** What all charts over time are told. */
export interface TimelineProps<T, S extends Series<T> = Series<T>> {
  title: string;
  description?: ReactNode;
  rows: T[];
  parts: S[];
  /** What a day or week is called, in full and as it is written below it. */
  name: (row: T) => string;
  mark: (row: T) => string;
  /** Numbers that belong to it and are not drawn. */
  more?: { label: string; value: (row: T) => string }[];
  format?: (value: number) => string;
}

/**
 * Which bars have their day written below them, the last one first: a few that are evenly apart.
 * Whole weeks lie between them once there are many days.
 */
export function labelled(length: number, most = 7): number[] {
  const step =
    [1, 2, 3, 7, 14, 28].find((step) => length / step <= most) ?? Math.ceil(length / most);
  const marks: number[] = [];
  for (let index = length - 1; index >= 0; index -= step) marks.push(index);
  return marks;
}

/**
 * The frame of a chart over time, with a column for each day or week. Each says its numbers on hover
 * and with the arrow keys, and all of them are in a table as well.
 */
export function Timeline<T>({
  title,
  description,
  rows,
  parts,
  name,
  mark,
  more = [],
  format = formatNumber,
  ticks,
  tick = formatShort,
  column,
  children,
}: TimelineProps<T> & {
  /** From zero to the top of the chart. */
  ticks: number[];
  /** How they are written. */
  tick?: (value: number) => string;
  /** What stands in the column of a day or week. */
  column?: (row: T) => ReactNode;
  /** What is drawn over all of them. */
  children?: (active: number | undefined) => ReactNode;
}) {
  const [active, setActive] = useState<number>();
  const top = ticks.at(-1)!;
  const marks = labelled(rows.length);
  const shown = active === undefined ? undefined : rows[active];
  const said = (value: number | null) => (value === null ? "–" : format(value));

  function move(event: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -rows.length, End: rows.length }[event.key];
    if (event.key === "Escape") setActive(undefined);
    if (!step) return;
    event.preventDefault();
    setActive((at = step > 0 ? -1 : rows.length) =>
      Math.min(rows.length - 1, Math.max(0, at + step)),
    );
  }

  return (
    <ChartPanel
      title={title}
      description={description}
      legend={
        parts.length > 1 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            {parts.map(({ label, className }) => (
              <li key={label} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2.5", className)} />
                {label}
              </li>
            ))}
          </ul>
        )
      }
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>When</Column>
              {[...parts, ...more].map(({ label }) => (
                <Column key={label} className={NUMBER}>
                  {label}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {rows.toReversed().map((row) => (
              <Row key={name(row)}>
                <Cell className="whitespace-nowrap">{name(row)}</Cell>
                {parts.map(({ label, value }) => (
                  <Cell key={label} className={NUMBER}>
                    {said(value(row))}
                  </Cell>
                ))}
                {more.map(({ label, value }) => (
                  <Cell key={label} className={NUMBER}>
                    {value(row)}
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
          className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <div aria-hidden="true" className="relative h-44 text-[0.8125rem] text-muted-foreground">
            {/* The widest one keeps the room. */}
            <span className="invisible grid tabular-nums">
              {ticks.map((at) => (
                <span key={at} className="h-0">
                  {tick(at)}
                </span>
              ))}
            </span>
            {ticks.map((at) => (
              <span
                key={at}
                className="absolute right-0 translate-y-1/2 whitespace-nowrap tabular-nums"
                style={{ bottom: `${(at / top) * 100}%` }}
              >
                {tick(at)}
              </span>
            ))}
          </div>
          <div className="relative h-44">
            {ticks.map((at) => (
              <div
                key={at}
                className="absolute inset-x-0 border-t border-border"
                style={{ bottom: `${(at / top) * 100}%` }}
              />
            ))}
            <div className="absolute inset-0 flex items-stretch">
              {rows.map((row, index) => (
                <div
                  key={name(row)}
                  onPointerEnter={() => setActive(index)}
                  onPointerDown={() => setActive(index)}
                  className={cn(
                    "relative flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 px-px",
                    index === active && "bg-foreground/[0.06]",
                  )}
                >
                  {column?.(row)}
                </div>
              ))}
            </div>
            {children?.(active)}
            {shown && active !== undefined && (
              <div
                className={cn(
                  "pointer-events-none absolute top-0 z-20 grid gap-1 bg-popover px-3 py-2 whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-foreground/10",
                  active * 2 >= rows.length ? "mr-2" : "ml-2",
                )}
                style={
                  active * 2 >= rows.length
                    ? { right: `${100 - (active / rows.length) * 100}%` }
                    : { left: `${((active + 1) / rows.length) * 100}%` }
                }
              >
                <span className="text-muted-foreground">{name(shown)}</span>
                {parts.map(({ label, value, className }) => (
                  <span key={label} className="flex items-center gap-2">
                    <span aria-hidden="true" className={cn("h-0.5 w-3", className)} />
                    <span className="font-medium tabular-nums">{said(value(shown))}</span>
                    <span className="text-muted-foreground">{label}</span>
                  </span>
                ))}
                {more.map(({ label, value }) => (
                  <span key={label} className="flex items-center gap-2 pl-5">
                    <span className="font-medium tabular-nums">{value(shown)}</span>
                    <span className="text-muted-foreground">{label}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <span />
          <div
            aria-hidden="true"
            className="flex pt-1.5 text-[0.8125rem] whitespace-nowrap text-muted-foreground"
          >
            {rows.map((row, index) => (
              <span key={name(row)} className="relative h-5 min-w-0 flex-1">
                {marks.includes(index) && (
                  <span
                    className={cn(
                      "absolute",
                      // Where there is little room, every other one is enough.
                      marks.indexOf(index) % 2 && "max-sm:hidden",
                      index === rows.length - 1 && rows.length > 12
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2",
                    )}
                  >
                    {mark(row)}
                  </span>
                )}
              </span>
            ))}
          </div>
          <span role="status" className="sr-only">
            {shown &&
              `${name(shown)}: ${[
                ...parts.map(({ label, value }) => `${said(value(shown))} ${label}`),
                ...more.map(({ label, value }) => `${value(shown)} ${label}`),
              ].join(", ")}`}
          </span>
        </div>
      )}
    </ChartPanel>
  );
}
