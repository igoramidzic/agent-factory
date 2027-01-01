import { useId } from "react";
import type { ModelResult } from "@af/admin-api";
import { ShareBar } from "@/components/bars";
import { ChartPanel } from "@/components/chart-panel";
import { ContenderName } from "@/components/evaluation-bits";
import { Plot } from "@/components/plot";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { formatDuration, formatNumber, formatShort } from "@/lib/format";
import { contenderKey, namesOf } from "@/lib/review-evaluations/names";
import { tokensOf } from "@/lib/review-evaluations/results";
import { fromZero, scores } from "@/lib/scale";

/** With more models than this, a dot for each shows better which of them stand out. */
const FEW = 4;

type Scored = Json<ModelResult> & { score: NonNullable<Json<ModelResult>["score"]> };

/** Whether a better model is worth what it takes. There is nothing to weigh with fewer than two. */
export function TokensAndScore({ results }: { results: Json<ModelResult>[] }) {
  const scored = results.flatMap((result) =>
    result.score ? [{ ...result, score: result.score }] : [],
  );
  if (scored.length < 2) return null;
  const name = namesOf(results);
  const few = scored.length <= FEW;
  return (
    <ChartPanel
      title="Score, tokens and time"
      description={
        few
          ? "Whether a better score is worth what it takes. Beside each score is the range in which it could lie."
          : "The best are at the top left: they find much with few tokens."
      }
      legend={
        !few &&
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
                  <ContenderName contender={result} among={results} />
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
      {() =>
        few ? (
          <Measures results={scored} name={name} />
        ) : (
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
        )
      }
    </ChartPanel>
  );
}

/** What each of a few models reaches and takes, as bars beside each other. The best stays first. */
function Measures({ results, name }: { results: Scored[]; name: (result: Scored) => string }) {
  return (
    <div className="grid gap-x-10 gap-y-6 md:grid-cols-3">
      <Measure
        title="Score"
        hint="More is better"
        rows={results.map((result) => ({
          name: name(result),
          note: result.partly && "on fewer pull requests",
          value: String(Math.round(result.score.value)),
          beside: `${Math.round(result.score.low)} to ${Math.round(result.score.high)}`,
          share: result.score.value / 100,
        }))}
      />
      <Measure
        title="Tokens for a review"
        hint="Less is better"
        rows={costs(results, name, tokensOf, formatShort)}
      />
      <Measure
        title="Time for a review"
        hint="Less is better"
        rows={costs(
          results,
          name,
          ({ seconds }) => seconds,
          (seconds) => formatDuration(seconds * 1000),
        )}
      />
    </div>
  );
}

interface Bar {
  name: string;
  note?: string | false;
  value: string;
  /** What helps to read the value: its range, or how many times the least it is. */
  beside?: string | false;
  /** Of the whole width, from 0 to 1. */
  share: number;
}

/** So many times the least is worth a word. */
const MORE = 1.1;

/** Bars up to the one that takes the most, with how many times the least each takes. */
function costs(
  results: Scored[],
  name: (result: Scored) => string,
  of: (result: Scored) => number,
  format: (value: number) => string,
): Bar[] {
  const values = results.map(of);
  const [least, most] = [Math.min(...values), Math.max(...values)];
  return results.map((result) => {
    const times = least > 0 ? of(result) / least : 1;
    return {
      name: name(result),
      value: format(of(result)),
      beside: times >= MORE && `${formatNumber(Number(times.toFixed(times < 10 ? 1 : 0)))}×`,
      share: most > 0 ? of(result) / most : 0,
    };
  });
}

function Measure({ title, hint, rows }: { title: string; hint: string; rows: Bar[] }) {
  const id = useId();
  return (
    <div className="grid content-start gap-3">
      <div className="flex items-baseline justify-between gap-3 border-b pb-1.5">
        <h3 id={id} className="font-medium">
          {title}
        </h3>
        <span className="text-muted-foreground">{hint}</span>
      </div>
      <ul aria-labelledby={id} className="grid gap-3">
        {rows.map(({ name, note, value, beside, share }) => (
          <li key={name} className="grid gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {name}
                {note && <span className="text-muted-foreground"> {note}</span>}
              </span>{" "}
              <span className="shrink-0 whitespace-nowrap tabular-nums">
                {beside && <span className="text-muted-foreground">{beside} </span>}
                <span className="ml-1 text-sm font-semibold">{value}</span>
              </span>
            </div>
            <ShareBar share={share} />
          </li>
        ))}
      </ul>
    </div>
  );
}
