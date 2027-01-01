import { Fragment } from "react";
import type { Contender, ModelResult } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { ShareOf } from "@/components/evaluations/numbers";
import { Panel } from "@/components/page";
import { Explained, Hint } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { count, formatDuration, formatNumber, formatShort } from "@/lib/format";
import { contenderKey } from "@/lib/review-evaluations/names";
import { tokensOf } from "@/lib/review-evaluations/results";
import { cn } from "@/lib/utils";
import { ContenderName } from "./names";
import { formatRate, SCORE_TEXT, ScoreBar } from "./score";

type Result = Json<ModelResult>;

/** The models side by side, the best first. */
export function Ranking({
  results,
  inUse,
  cases,
}: {
  results: Result[];
  inUse?: Contender | null;
  /** Pull requests that a full comparison has. Without it, all had the same ones. */
  cases?: number;
}) {
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Model</Column>
            <Column>
              <Explained text={SCORE_TEXT}>Score</Explained>
            </Column>
            <Column className="max-xl:hidden">
              <Explained text="On the pull requests that both have reviewed. Which of them are hard cancels out there, so this tells more than two bars that overlap.">
                Behind the best
              </Explained>
            </Column>
            <Column className="max-sm:hidden">Bugs found</Column>
            <Column className={cn(NUMBER, "max-md:hidden")}>
              <Explained text="Wrong findings in a review, on average.">False alarms</Explained>
            </Column>
            <Column className={cn(NUMBER, "max-md:hidden")}>
              <Explained text="What the model read and wrote for a review, on average. The judge is not in it.">
                Tokens
              </Explained>
            </Column>
            <Column className={cn(NUMBER, "max-lg:hidden")}>
              <Explained text="Half of its reviews took less, and half took more.">Time</Explained>
            </Column>
          </Row>
        </Head>
        <Body>
          {results.map((result, index) => (
            <Fragment key={contenderKey(result)}>
              {result.partly && !results[index - 1]?.partly && (
                <Row className="bg-muted/50 hover:bg-muted/50">
                  <Cell colSpan={7} className="py-2 text-muted-foreground">
                    Tried on fewer pull requests, so their scores say less
                  </Cell>
                </Row>
              )}
              <Row>
                <Cell className="min-w-40">
                  <ContenderName contender={result} among={results} inUse={inUse} />
                  <Notes result={result} cases={cases} />
                </Cell>
                <Cell>
                  <ScoreBar score={result.score} />
                  {/* The columns that a phone has no room for. */}
                  <div className="mt-1 grid text-muted-foreground sm:hidden">
                    <span>
                      <ShareOf share={result.bugs} /> bugs
                    </span>
                    <span>{formatRate(result.falseAlarms)} false alarms a review</span>
                    <span>{formatShort(tokensOf(result))} tokens a review</span>
                  </div>
                </Cell>
                <Cell className="max-xl:hidden">
                  <Behind result={result} first={!index} />
                </Cell>
                <Cell className="max-sm:hidden">
                  <ShareOf share={result.bugs} />
                </Cell>
                <Cell className={cn(NUMBER, "max-md:hidden")}>
                  {result.reviews ? formatRate(result.falseAlarms) : "–"}
                </Cell>
                <Cell className={cn(NUMBER, "max-md:hidden")}>
                  <TokenCount result={result} />
                </Cell>
                <Cell className={cn(NUMBER, "whitespace-nowrap max-lg:hidden")}>
                  {result.reviews ? formatDuration(result.seconds * 1000) : "–"}
                </Cell>
              </Row>
            </Fragment>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}

function Behind({ result: { behind, score }, first }: { result: Result; first: boolean }) {
  if (first || !score) return <span className="text-muted-foreground">–</span>;
  if (!behind)
    return (
      <Hint text="It takes at least five pull requests that both have reviewed.">
        <span className="text-muted-foreground">Too few to tell</span>
      </Hint>
    );
  if (behind.tied) return <span className="text-muted-foreground">Too close to tell</span>;
  const points = count(Math.round(Math.abs(behind.by)), "point");
  // Only one that had an easier part of the pull requests can be better than the best of them.
  return behind.by < 0 ? `${points} ahead` : points;
}

/** What a reader of the numbers should know about one model. */
function Notes({
  result: { reviews, cases: had, unfinished, replaced },
  cases,
}: {
  result: Result;
  cases?: number;
}) {
  return (
    <div className="grid text-muted-foreground">
      {cases !== undefined && had < cases && (
        <span>
          on {formatNumber(had)} of {count(cases, "pull request")}
        </span>
      )}
      {unfinished > 0 && (
        <span className="text-warning">
          no result in {formatNumber(unfinished)} of {count(reviews, "review")}
        </span>
      )}
      {replaced.map(({ model, reviews }) => (
        <Hint
          key={model}
          text="Its provider let another model take over, for example because this one declined to answer. The score is that of both."
        >
          <span className="text-warning">
            {modelName(model)} answered in {count(reviews, "review")}
          </span>
        </Hint>
      ))}
    </div>
  );
}

function TokenCount({ result }: { result: Result }) {
  const { input, cached, output } = result.tokens;
  if (!result.reviews) return "–";
  return (
    <Hint
      text={`It read ${formatNumber(input)} tokens, ${formatNumber(cached)} of them from the cache of its provider, and wrote ${formatNumber(output)}.`}
    >
      <span className="tabular-nums">{formatShort(tokensOf(result))}</span>
    </Hint>
  );
}
