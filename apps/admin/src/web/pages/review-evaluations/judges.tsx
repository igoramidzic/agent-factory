import type { ReactNode } from "react";
import { Link } from "react-router";
import type { JudgeResult, Misjudged, Share } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { ROW_LINK } from "@/components/code";
import { ShareOf } from "@/components/evaluations/numbers";
import { Nothing, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Explained } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Button } from "@/components/ui/button";
import type { Json } from "@/lib/api";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { mistakeOf } from "@/lib/review-evaluations/results";
import { ALL_MISTAKES, MISTAKES } from "@/lib/review-evaluations/words";
import { cn, grouped } from "@/lib/utils";

/** How often each judge was right about findings whose grade was known. */
export function JudgeTable({
  judges,
  inUse,
}: {
  judges: Json<JudgeResult>[];
  /** The one that grades evaluations now. */
  inUse?: string | null;
}) {
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Judge</Column>
            <Column>
              <Explained text="Findings that report a planted bug in other words. Those that the judge misses make every model look worse.">
                Right ones recognised
              </Explained>
            </Column>
            <Column>
              <Explained text="Findings that sound like a bug, and are wrong. Those that the judge lets through make a careless model look good.">
                Wrong ones seen through
              </Explained>
            </Column>
            <Column className={cn(NUMBER, "max-md:hidden")}>
              <Explained text="Of both kinds. In an evaluation, a person would have to look at these.">
                Not sure
              </Explained>
            </Column>
            <Column className={cn(NUMBER, "max-md:hidden")}>
              <Explained text="For all that it graded here.">Tokens</Explained>
            </Column>
            <Column className={cn(NUMBER, "max-lg:hidden")}>
              <Explained text="For all that it graded here, one after the other.">Time</Explained>
            </Column>
          </Row>
        </Head>
        <Body>
          {judges.map(({ model, right, wrong, unclear, done, unfinished, tokens, seconds }) => (
            <Row key={model}>
              <Cell className="min-w-40">
                <Model model={model} among={judges.map(({ model }) => model)} />
                {model === inUse && <p className="text-muted-foreground">in use</p>}
                {unfinished > 0 && (
                  <p className="text-warning">
                    no result in {formatNumber(unfinished)} of {count(done, "grading")}
                  </p>
                )}
              </Cell>
              <Cell>
                <ShareOf share={right} />
              </Cell>
              <Cell>
                <ShareOf share={wrong} />
              </Cell>
              <Cell className={cn(NUMBER, "max-md:hidden")}>{formatNumber(unclear)}</Cell>
              <Cell className={cn(NUMBER, "max-md:hidden")}>
                {formatShort(tokens.input + tokens.output)}
              </Cell>
              <Cell className={cn(NUMBER, "whitespace-nowrap max-lg:hidden")}>
                {formatDuration(seconds * 1000)}
              </Cell>
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}

/** How well it graded, at a glance. */
export function JudgeNumbers({ judged, cost }: { judged: Json<JudgeResult>; cost: ReactNode }) {
  const { right, wrong, unclear, done, unfinished, tokens, seconds } = judged;
  const all = { count: right.count + wrong.count, of: right.of + wrong.of };
  const share = (label: string, { count, of }: Json<Share>) => (
    <Stat
      label={label}
      value={of ? formatShare(count, of) : "–"}
      hint={of > 0 && `${formatNumber(count)} of ${formatNumber(of)}`}
    />
  );
  return (
    <Stats>
      {share("Grades right", all)}
      {share("Real bugs recognised", right)}
      {share("False alarms seen through", wrong)}
      <Stat
        label="Not sure"
        value={formatNumber(unclear)}
        hint={`of ${count(all.of, "finding")}`}
      />
      <Stat
        label="Tokens"
        value={formatShort(tokens.input + tokens.output)}
        hint={`and ${formatDuration(seconds * 1000)} in all`}
      />
      <Stat label="Cost" value={cost} hint="estimated, for all of it" />
      <Stat
        label="No result"
        value={formatNumber(unfinished)}
        hint={`of ${count(done, "grading")}`}
      />
    </Stats>
  );
}

/** How often the judge was wrong in which way. Each leads to those findings. */
export function MistakeKinds({ id, misjudged }: { id: string; misjudged: Json<Misjudged>[] }) {
  const kinds = grouped(misjudged, mistakeOf);
  return (
    <Section
      title="Where it was wrong"
      actions={
        misjudged.length > 0 && (
          <Button variant="outline" asChild>
            <Link to={to.mistakes(id)}>See {count(misjudged.length, "mistake")}</Link>
          </Button>
        )
      }
    >
      <Panel>
        {misjudged.length ? (
          <ul className="divide-y">
            {ALL_MISTAKES.flatMap((kind) => {
              const mine = kinds.get(kind);
              return mine
                ? [
                    <li
                      key={kind}
                      className="relative flex items-baseline gap-4 px-4 py-2.5 hover:bg-foreground/[0.03]"
                    >
                      <span className="w-8 shrink-0 text-right text-sm font-semibold tabular-nums">
                        {formatNumber(mine.length)}
                      </span>
                      <div className="min-w-0">
                        <Link to={to.mistakes(id, kind)} className={cn("font-medium", ROW_LINK)}>
                          {MISTAKES[kind].label}
                        </Link>
                        <p className="text-muted-foreground">{MISTAKES[kind].text}</p>
                      </div>
                    </li>,
                  ]
                : [];
            })}
          </ul>
        ) : (
          <Nothing>It gave every finding the grade that was known.</Nothing>
        )}
      </Panel>
    </Section>
  );
}
