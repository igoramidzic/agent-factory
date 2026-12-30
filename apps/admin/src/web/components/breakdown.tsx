/** Lists that say what a number is made of. */

import { useState, type ReactNode } from "react";
import { ShareBar, Spark } from "@/components/bars";
import { Nothing, Panel } from "@/components/page";
import { NUMBER } from "@/components/table";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/lib/format";

const Title = ({ title, description }: { title: string; description?: ReactNode }) => (
  <div className="grid gap-0.5 border-b px-4 py-2.5">
    <h2 className="text-sm font-medium">{title}</h2>
    {description && <p className="text-muted-foreground">{description}</p>}
  </div>
);

/** What else there is to say, under the rows. */
export const Below = ({ children }: { children: ReactNode }) =>
  children && <p className="border-t px-4 py-2.5 text-muted-foreground">{children}</p>;

/** The first rows of a long list, and what brings the others. */
export function useFirst<T>(rows: T[], first: number): { shown: T[]; more: ReactNode } {
  const [all, setAll] = useState(false);
  return {
    shown: all ? rows : rows.slice(0, first),
    more: rows.length > first && (
      <div className="border-t px-4 py-2">
        <Button variant="link" className="px-0" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${formatNumber(rows.length)}`}
        </Button>
      </div>
    ),
  };
}

/** What went wrong, how often, and whether it still does. */
export function Causes({
  title,
  description,
  none,
  rows,
  below,
}: {
  title: string;
  description?: ReactNode;
  none: string;
  rows: {
    label: string;
    text: string;
    count: number;
    /** For each day or week. */
    periods: number[];
    more?: ReactNode;
  }[];
  below?: ReactNode;
}) {
  return (
    <Panel>
      <Title title={title} description={rows.length > 0 && description} />
      {rows.length ? (
        <ul className="divide-y">
          {rows.map(({ label, text, count, periods, more }) => (
            <li key={label} className="flex items-start gap-4 px-4 py-2.5">
              <span className="w-10 shrink-0 text-right font-medium tabular-nums">
                {formatNumber(count)}
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span>{label}</span>
                <span className="text-muted-foreground">{text}</span>
                {more && <span className="text-muted-foreground">{more}</span>}
              </span>
              <span className="w-24 shrink-0 sm:w-32">
                <Spark values={periods} className="bg-negative" />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{none}</Nothing>
      )}
      <Below>{below}</Below>
    </Panel>
  );
}

const FIRST = 12;

/** Rows with a bar for how large each is. */
export function Breakdown({
  title,
  description,
  rows,
  none = "Nothing yet.",
  below,
}: {
  title: string;
  description?: ReactNode;
  rows: {
    key: string;
    label: ReactNode;
    hint?: ReactNode;
    /** Of the whole or of the largest one. */
    share: number;
    value: ReactNode;
    /** The colour of its bar. */
    className?: string;
  }[];
  none?: string;
  below?: ReactNode;
}) {
  const { shown, more } = useFirst(rows, FIRST);
  return (
    <Panel>
      <Title title={title} description={description} />
      {rows.length ? (
        <ul className="divide-y">
          {shown.map(({ key, label, hint, share, value, className }) => (
            <li
              key={key}
              className="grid grid-cols-[minmax(0,1fr)_minmax(3rem,25%)_5.5rem] items-center gap-3 px-4 py-2.5"
            >
              <span className="grid min-w-0 gap-0.5">
                <span className="[overflow-wrap:anywhere]">{label}</span>
                {hint && <span className="text-muted-foreground">{hint}</span>}
              </span>
              <ShareBar share={share} className={className} />
              <span className={NUMBER}>{value}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{none}</Nothing>
      )}
      {more}
      <Below>{below}</Below>
    </Panel>
  );
}
