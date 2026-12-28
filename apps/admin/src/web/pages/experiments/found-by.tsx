import { useState } from "react";
import type { ModelResult } from "@af/admin-api";
import { ContenderName, shadeOf } from "@/components/experiment-bits";
import { Segments } from "@/components/filters";
import { Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { contenderKey } from "@/lib/experiments";
import { formatShare } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BUG_GROUPS } from "@/lib/words";

type Group = keyof typeof BUG_GROUPS;
const GROUPS = Object.keys(BUG_GROUPS) as Group[];

/** Which bugs each model finds, and which it overlooks. */
export function FoundBy({ results }: { results: Json<ModelResult>[] }) {
  const [group, setGroup] = useState<Group>("reach");
  const columns = Object.entries<string>(BUG_GROUPS[group].names).filter(([name]) =>
    results.some((result) => sharesOf(result, group)[name]!.of),
  );
  return (
    <Section
      title="Which bugs they find"
      description="The share of the planted bugs of each kind that a model has found. The stronger the shade, the more."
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
              <Column>Model</Column>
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
                <Cell className="min-w-40">
                  <ContenderName contender={result} />
                </Cell>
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
