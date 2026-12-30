import { Link } from "react-router";
import type { JudgeResult, Misjudged } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { LINK } from "@/components/code";
import { ShareOf } from "@/components/evaluation-bits";
import { Nothing, Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { Explained, State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { count, formatDuration, formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { VERDICT_WORDS } from "@/lib/words";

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
              <Explained text="Findings that report a planted bug, in other words than the ones that the judge knows it by. It has to see which bug they mean. Those that it misses make every model look worse.">
                Right ones recognised
              </Explained>
            </Column>
            <Column>
              <Explained text="Findings that sound like a planted bug, or like another one, and are wrong. Judges tend to believe them. Those that it lets through make a careless model look good.">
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
                <Model model={model} />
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

/** The findings on which a judge was wrong, with what both sides say. */
export function MisjudgedList({ misjudged }: { misjudged: Json<Misjudged>[] }) {
  return (
    <Section
      title={
        misjudged.length
          ? `Where a judge was wrong: ${count(misjudged.length, "time")}`
          : "Where a judge was wrong"
      }
    >
      <Panel>
        {misjudged.length ? (
          <ul className="divide-y">
            {misjudged.map((finding) => (
              <li key={finding.id} className="grid gap-2 px-4 py-4">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <Model model={finding.model} />
                  <span className="text-muted-foreground">said</span>
                  <State word={VERDICT_WORDS[finding.verdict]} />
                </div>
                <h3 className="font-medium [overflow-wrap:anywhere]">
                  <Prose>{finding.title}</Prose>
                </h3>
                <p className="text-muted-foreground">
                  <Written>{`${finding.path}:${finding.line}`}</Written> in{" "}
                  <Link to={to.trial(finding.trial)} className={LINK}>
                    <Written>{finding.caseId}</Written>
                  </Link>
                </p>
                <p className="max-w-3xl leading-relaxed [overflow-wrap:anywhere]">
                  <Prose>{finding.problem}</Prose>
                </p>
                <dl className="grid max-w-3xl gap-2 border-l-2 pl-3 leading-relaxed">
                  <div>
                    <dt className="text-muted-foreground">What is known</dt>
                    <dd>
                      {finding.bug ? (
                        <>
                          It reports the bug <Written>{finding.bug}</Written>.
                        </>
                      ) : (
                        <>
                          It is wrong. <Prose>{finding.because ?? ""}</Prose>
                        </>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">What the judge said</dt>
                    <dd>
                      <Prose>{finding.said}</Prose>
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <Nothing>It gave every finding the grade that was known.</Nothing>
        )}
      </Panel>
    </Section>
  );
}
