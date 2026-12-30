import type { ModelResult } from "@af/admin-api";
import { ChartPanel } from "@/components/chart-panel";
import { ContenderName } from "@/components/evaluation-bits";
import { Plot } from "@/components/plot";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { contenderKey, namesOf, tokensOf } from "@/lib/evaluations";
import { formatDuration, formatNumber, formatShort } from "@/lib/format";
import { fromZero, scores } from "@/lib/scale";

/** Whether a better model is worth what it takes. There is nothing to weigh with fewer than two. */
export function TokensAndScore({ results }: { results: Json<ModelResult>[] }) {
  const scored = results.flatMap((result) =>
    result.score ? [{ ...result, score: result.score }] : [],
  );
  if (scored.length < 2) return null;
  const name = namesOf(results);
  return (
    <ChartPanel
      title="Score and tokens"
      description="The best ones are at the top left: they find much with few tokens. The lines are the range in which a score could lie."
      legend={
        scored.some(({ partly }) => partly) && (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <span aria-hidden="true" className="size-2.5 border-2 border-chart-1" />
            Tried on fewer pull requests
          </p>
        )
      }
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>Model</Column>
              <Column className={NUMBER}>Score</Column>
              <Column className={NUMBER}>Read</Column>
              <Column className={NUMBER}>From the cache</Column>
              <Column className={NUMBER}>Written</Column>
              <Column className={NUMBER}>Time</Column>
            </Row>
          </Head>
          <Body>
            {scored.map((result) => (
              <Row key={contenderKey(result)}>
                <Cell>
                  <ContenderName contender={result} />
                </Cell>
                <Cell className={NUMBER}>{Math.round(result.score.value)}</Cell>
                <Cell className={NUMBER}>{formatNumber(result.tokens.input)}</Cell>
                <Cell className={NUMBER}>{formatNumber(result.tokens.cached)}</Cell>
                <Cell className={NUMBER}>{formatNumber(result.tokens.output)}</Cell>
                <Cell className={NUMBER}>{formatDuration(result.seconds * 1000)}</Cell>
              </Row>
            ))}
          </Body>
        </Table>
      )}
    >
      {() => (
        <Plot
          name="Score of each model, by the tokens that it takes"
          x={{ ...fromZero(Math.max(...scored.map(tokensOf))), title: "Tokens for a review" }}
          y={{ ...scores(Math.min(...scored.map(({ score }) => score.low))), title: "Score" }}
          dots={scored.map((result) => ({
            x: tokensOf(result),
            y: result.score.value,
            low: result.score.low,
            high: result.score.high,
            open: result.partly,
            name: name(result),
            label: name(result),
            facts: [
              {
                value: String(Math.round(result.score.value)),
                label: `of 100, or between ${Math.round(result.score.low)} and ${Math.round(result.score.high)}`,
              },
              { value: formatShort(tokensOf(result)), label: "tokens a review" },
              { value: formatDuration(result.seconds * 1000), label: "a review" },
            ],
          }))}
          height={260}
        />
      )}
    </ChartPanel>
  );
}
