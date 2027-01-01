import type { GroupResult, ModelResult } from "@af/admin-api";
import { shadeOf } from "@/components/evaluations/numbers";
import { Panel, Section } from "@/components/page";
import { Explained } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { count, formatShare, formatShort } from "@/lib/format";
import { tokensOf } from "@/lib/review-evaluations/results";
import { ALL_CASE_GROUPS, CASE_GROUPS } from "@/lib/review-evaluations/words";
import { cn } from "@/lib/utils";

/** How a model does with small, large and infrastructure changes, and in a large repository. */
export function ByGroup({ result }: { result: Json<ModelResult> }) {
  const had = ALL_CASE_GROUPS.filter((name) => result.groups.some(({ group }) => group === name));
  // With one there is nothing to tell apart.
  if (had.length < 2) return null;
  return (
    <Section
      title="By kind of pull request"
      description="Bugs found, false alarms, and tokens for a review."
    >
      <Panel>
        <Table className="border-separate border-spacing-0">
          <Head>
            <Row>
              {had.map((group) => (
                <Column key={group} className="text-center align-bottom whitespace-normal">
                  <Explained text={CASE_GROUPS[group].text}>{CASE_GROUPS[group].label}</Explained>
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            <Row>
              {had.map((name) => (
                <Cell key={name} className="p-0.5 align-middle">
                  <Group result={result.groups.find(({ group }) => group === name)!} />
                </Cell>
              ))}
            </Row>
          </Body>
        </Table>
      </Panel>
    </Section>
  );
}

function Group({ result }: { result: Json<GroupResult> }) {
  const { bugs, falseAlarms, reviews, cases, unfinished } = result;
  return (
    <div className="grid min-w-32 text-center tabular-nums">
      <span className={cn("grid px-2 py-1.5", shadeOf(bugs))}>
        {bugs.of ? formatShare(bugs.count, bugs.of) : "No bugs"}
        <span className="text-[0.75rem] opacity-80">
          {bugs.of ? `${bugs.count} of ${bugs.of}` : count(cases, "pull request")}
        </span>
      </span>
      <span className="grid px-2 py-1 text-[0.75rem] text-muted-foreground">
        <span>
          {count(Math.round(falseAlarms * reviews), "false alarm")} in {count(reviews, "review")}
        </span>
        <span>{formatShort(tokensOf(result))} tokens a review</span>
        {unfinished > 0 && <span className="text-warning">{unfinished} without a result</span>}
      </span>
    </div>
  );
}
