/** What the pages about grading have in common. */

import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Listed, Share } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Choice, Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count, formatNumber, formatShare } from "@/lib/format";

/** How far the judge in use can be trusted. */
export const JudgeSection = ({
  inUse,
  begin,
  shares,
  none,
  children,
}: {
  /** The model. */
  inUse: string | null;
  /** The form that tries another one. */
  begin: string;
  /** What is known of it. `none`: what to say where nothing is. */
  shares: { label: string; share: Share | undefined; unit?: string; none: string }[];
  /** What to say while no model was tried. */
  none: string;
  /** All that were tried. */
  children: ReactNode;
}) => (
  <Section
    title="How far the judge can be trusted"
    actions={
      <Button variant="outline" asChild>
        <Link to={begin}>Try a model as a judge</Link>
      </Button>
    }
  >
    <Stats>
      <Stat
        label="Judge in use"
        value={
          <span className="font-mono text-sm font-medium [overflow-wrap:anywhere]">
            {inUse ? modelName(inUse) : "None yet"}
          </span>
        }
        hint={inUse ? "of the newest evaluation" : undefined}
      />
      {shares.map(({ label, share, unit, none }) => (
        <Stat
          key={label}
          label={label}
          value={share?.of ? formatShare(share.count, share.of) : "–"}
          hint={
            share?.of
              ? `${formatNumber(share.count)} of ${unit ? count(share.of, unit) : formatNumber(share.of)}`
              : none
          }
        />
      ))}
    </Stats>
    {children || (
      <Panel>
        <Nothing>{none}</Nothing>
      </Panel>
    )}
  </Section>
);

/** Which grades there are to look at, by the filter in the address. */
export type GradeTexts = Record<
  "open" | "sample" | "ruled",
  { title: string; text?: string; none: string }
>;

/** Grades that a person should decide or look over. */
export function GradeList<Row>({
  path,
  label,
  texts,
  open,
  children,
}: {
  path: string;
  /** For a screen reader. */
  label: string;
  texts: GradeTexts;
  /** So many wait for a person. */
  open: number;
  children: (row: Json<Row>) => ReactNode;
}) {
  const filters = useFilters();
  const { get, skip } = filters;
  const chosen = texts[get("filter") as keyof GradeTexts] ?? texts.open;
  const query = useApi<Listed<Row>>(path, {
    filter: get("filter"),
    evaluation: get("evaluation"),
    skip,
  });
  return (
    <Section
      title={chosen.title}
      description={chosen.text}
      actions={
        <Choice
          filters={filters}
          name="filter"
          label={label}
          options={[
            { value: "open", label: "To look at", count: open },
            { value: "sample", label: "Random sample" },
            { value: "ruled", label: "Graded by people" },
          ]}
        />
      }
    >
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            shown={rows.length}
            none={<Nothing>{chosen.none}</Nothing>}
          >
            <ul className="divide-y">{rows.map((row) => children(row))}</ul>
          </Paged>
        )}
      </Loaded>
    </Section>
  );
}
