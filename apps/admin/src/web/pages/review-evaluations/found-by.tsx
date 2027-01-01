import { useState } from "react";
import type { ModelResult } from "@af/admin-api";
import { shadeOf } from "@/components/evaluations/numbers";
import { Segments } from "@/components/filters";
import { Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { formatShare } from "@/lib/format";
import { contenderKey } from "@/lib/review-evaluations/names";
import { BUG_GROUPS } from "@/lib/review-evaluations/words";
import { cn } from "@/lib/utils";
import { ContenderName } from "./names";

type Group = keyof typeof BUG_GROUPS;
const GROUPS = Object.keys(BUG_GROUPS) as Group[];

/** Which bugs each model finds, and which it overlooks. One alone needs no name. */
export function FoundBy({ results }: { results: Json<ModelResult>[] }) {
  const [group, setGroup] = useState<Group>("reach");
  const alone = results.length === 1;
  const columns = Object.entries<string>(BUG_GROUPS[group].names).filter(([name]) =>
    results.some((result) => sharesOf(result, group)[name]!.of),
  );
  return (
    <Section
      title={alone ? "Which bugs it finds" : "Which bugs they find"}
      description={`The share of the planted bugs of each kind that ${alone ? "it" : "a model"} found.`}
      actions={
        <Segments
          label="What the bugs are told apart by"
          options={GROUPS.map((value) => ({ value, label: BUG_GROUPS[value].title }))}
          value={group}
          onChange={(value) => setGroup(value as Group)}
        />
      }
    >
      <Panel>
        <Table className="border-separate border-spacing-0">
          <Head>
            <Row>
              {!alone && <Column>Model</Column>}
              {columns.map(([name, label]) => (
                <Column key={name} className="text-center align-bottom whitespace-normal">
                  {label}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {results.map((result) => (
              <Row key={contenderKey(result)}>
                {!alone && (
                  <Cell className="min-w-40">
                    <ContenderName contender={result} among={results} />
                  </Cell>
                )}
                {columns.map(([name]) => {
                  const share = sharesOf(result, group)[name]!;
                  return (
                    <Cell key={name} className="p-0.5 align-middle">
                      <span
                        className={cn(
                          "grid min-w-20 place-content-center px-2 py-1.5 text-center tabular-nums",
                          shadeOf(share),
                        )}
                      >
                        {share.of ? formatShare(share.count, share.of) : "–"}
                        <span className="text-[0.75rem] opacity-80">
                          {share.count} of {share.of}
                        </span>
                      </span>
                    </Cell>
                  );
                })}
              </Row>
            ))}
          </Body>
        </Table>
      </Panel>
    </Section>
  );
}

const sharesOf = (
  result: Json<ModelResult>,
  group: Group,
): Record<string, { count: number; of: number }> => result[group];
