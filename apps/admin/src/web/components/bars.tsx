import { ChartColumnIcon, Table2Icon } from "lucide-react";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Panel } from "@/components/page";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Button } from "@/components/ui/button";
import { formatNumber, formatShort } from "@/lib/format";
import { cn } from "@/lib/utils";

/** One part of each bar. The first stands on the ground. */
export interface Part<T> {
  label: string;
  value: (row: T) => number;
  /** The colour of its bar. */
  className: string;
}

/** Round numbers from zero to just above the highest bar. */
export function ticksFor(highest: number): number[] {
  if (highest <= 0) return [0, 1];
  const rough = highest / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  // Half a turn does not exist.
  const step = Math.max(1, ([1, 2, 5, 10].find((nice) => nice * power >= rough) ?? 10) * power);
  return Array.from({ length: Math.ceil(highest / step) + 1 }, (_, index) => index * step);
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
 * Bars over time, one for each day or week. Each says its numbers on hover and with the arrow keys,
 * and all of them are in a table as well.
 */
export function Bars<T>({
  title,
  description,
  rows,
  parts,
  name,
  mark,
  more = [],
  format = formatNumber,
}: {
  title: string;
  description?: ReactNode;
  rows: T[];
  parts: Part<T>[];
  /** What a bar stands for, in full and as it is written below it. */
  name: (row: T) => string;
  mark: (row: T) => string;
  /** Numbers that belong to a day and are not in its bar. */
  more?: { label: string; value: (row: T) => ReactNode }[];
  format?: (value: number) => string;
}) {
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<number>();
  const heading = useId();
  const sum = (row: T) => parts.reduce((sum, { value }) => sum + value(row), 0);
  const ticks = ticksFor(Math.max(0, ...rows.map(sum)));
  const top = ticks.at(-1)!;
  const marks = labelled(rows.length);
  const shown = active === undefined ? undefined : rows[active];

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
    <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-0.5">
          <h2 id={heading} className="text-sm font-medium">
            {title}
          </h2>
          {description && <p className="text-muted-foreground">{description}</p>}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={table ? "Show as a chart" : "Show as a table"}
          title={table ? "Show as a chart" : "Show as a table"}
          onClick={() => setTable(!table)}
        >
          {table ? <ChartColumnIcon /> : <Table2Icon />}
        </Button>
      </div>
      {parts.length > 1 && !table && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {parts.map(({ label, className }) => (
            <li key={label} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2.5", className)} />
              {label}
            </li>
          ))}
        </ul>
      )}
      {table ? (
        <div className="-mx-4 max-h-96 overflow-y-auto border-t">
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
                      {format(value(row))}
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
        </div>
      ) : (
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
            <span className="invisible tabular-nums">{formatShort(top)}</span>
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-0 translate-y-1/2 tabular-nums"
                style={{ bottom: `${(tick / top) * 100}%` }}
              >
                {formatShort(tick)}
              </span>
            ))}
          </div>
          <div className="relative h-44">
            {ticks.map((tick) => (
              <div
                key={tick}
                className="absolute inset-x-0 border-t border-border"
                style={{ bottom: `${(tick / top) * 100}%` }}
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
                  {parts.map(({ label, value, className }) =>
                    value(row) ? (
                      <div
                        key={label}
                        className={cn("min-h-0.5 w-full max-w-6", className)}
                        style={{ height: `${(value(row) / top) * 100}%` }}
                      />
                    ) : null,
                  )}
                </div>
              ))}
            </div>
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
                    <span className="font-medium tabular-nums">{format(value(shown))}</span>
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
              `${name(shown)}: ${parts.map(({ label, value }) => `${format(value(shown))} ${label}`).join(", ")}`}
          </span>
        </div>
      )}
    </Panel>
  );
}

/** How much of the largest one a row has, beside its number. */
export function ShareBar({ share, className }: { share: number; className?: string }) {
  return (
    <span aria-hidden="true" className="block h-2 w-full bg-muted">
      <span
        className={cn("block h-full bg-chart-1", className)}
        style={{ width: `${Math.max(share > 0 ? 1 : 0, Math.min(1, share) * 100)}%` }}
      />
    </span>
  );
}
