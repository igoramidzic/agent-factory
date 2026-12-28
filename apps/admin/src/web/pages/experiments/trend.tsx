import type { Contender, PastScore } from "@af/admin-api";
import { Link } from "react-router";
import { ChartPanel } from "@/components/chart-panel";
import { LINK } from "@/components/code";
import { ContenderName } from "@/components/experiment-bits";
import { Plot } from "@/components/plot";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { contenderKey, differenceOf, listOf, namesOf, runsOf, shortName } from "@/lib/experiments";
import { formatDate, formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { overTime, scores } from "@/lib/scale";
import { cn } from "@/lib/utils";

type Past = Json<PastScore>;

const dayOf = ({ at }: Past) => formatDate(at, { year: "numeric" });

/** The scores of each model, one for each experiment. */
export function Trend({ past, inUse }: { past: Past[]; inUse: Contender | null }) {
  const models = new Map<string, Past[]>();
  for (const score of past)
    models.set(contenderKey(score), [...(models.get(contenderKey(score)) ?? []), score]);
  const last = (scores: Past[]) => scores.at(-1)!;
  const rows = [...models.values()].sort((a, b) => last(b).at.localeCompare(last(a).at));
  // A single score is in the ranking. There is nothing to see of it over time.
  const several = rows.filter((mine) => mine.length > 1);
  const name = namesOf(rows.map(last));
  const once = rows.filter((mine) => mine.length === 1).map((mine) => name(mine[0]!));
  const x = { ...overTime(past.map(({ at }) => Date.parse(at))), title: "" };
  const y = { ...scores(Math.min(...past.map(({ score }) => score.low))), title: "Score" };
  return (
    <ChartPanel
      title="Scores over time"
      description="One for each experiment, with the range in which it could lie. A line joins two that can be compared: the pull requests, the grading and the instructions for the reviewer were the same."
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>Experiment</Column>
              <Column>Model</Column>
              <Column className={NUMBER}>Score</Column>
              <Column className={NUMBER}>Pull requests</Column>
              <Column className={NUMBER}>Tokens</Column>
              <Column>Judge</Column>
              <Column>Not the same as before</Column>
            </Row>
          </Head>
          <Body>
            {past.toReversed().map((score) => (
              <Row key={`${score.experiment} ${contenderKey(score)}`}>
                <Cell>
                  <Link to={to.experiment(score.experiment)} className={LINK}>
                    {score.name || dayOf(score)}
                  </Link>
                  {score.name && <p className="text-muted-foreground">{dayOf(score)}</p>}
                </Cell>
                <Cell>
                  <ContenderName contender={score} />
                </Cell>
                <Cell className={cn(NUMBER, "whitespace-nowrap")}>
                  {Math.round(score.score.value)}
                  <span className="text-muted-foreground">
                    {" "}
                    ({Math.round(score.score.low)}–{Math.round(score.score.high)})
                  </span>
                </Cell>
                <Cell className={NUMBER}>{score.cases}</Cell>
                <Cell className={NUMBER}>
                  {formatShort(score.tokens.input + score.tokens.output)}
                </Cell>
                <Cell className="text-muted-foreground">
                  {score.judge && shortName(score.judge)}
                </Cell>
                <Cell className="min-w-44 text-muted-foreground">{differenceOf(score) || "–"}</Cell>
              </Row>
            ))}
          </Body>
        </Table>
      )}
    >
      {() => (
        <>
          {several.length > 0 && (
            <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
              {several.map((mine) => (
                <li
                  key={contenderKey(mine[0]!)}
                  className="grid grid-cols-[minmax(0,1fr)] content-between gap-3"
                >
                  <h3>
                    <ContenderName contender={mine[0]!} inUse={inUse} />
                  </h3>
                  <Plot
                    name={`Scores of ${mine[0]!.model} over time`}
                    x={x}
                    y={y}
                    height={128}
                    lines={runsOf(mine).map((run) =>
                      run.map(({ at, score }) => ({ x: Date.parse(at), y: score.value })),
                    )}
                    dots={mine.map((past) => ({
                      x: Date.parse(past.at),
                      y: past.score.value,
                      low: past.score.low,
                      high: past.score.high,
                      name: [past.name, dayOf(past)].filter(Boolean).join(", "),
                      facts: [
                        {
                          value: String(Math.round(past.score.value)),
                          label: `or between ${Math.round(past.score.low)} and ${Math.round(past.score.high)}`,
                        },
                        {
                          value: formatShort(past.tokens.input + past.tokens.output),
                          label: "tokens a review",
                        },
                        { value: formatNumber(past.cases), label: "pull requests" },
                        ...(past.differs.length
                          ? [{ value: "Not to be compared", label: `with ${differenceOf(past)}` }]
                          : []),
                      ],
                      to: to.experiment(past.experiment),
                    }))}
                  />
                </li>
              ))}
            </ul>
          )}
          {once.length > 0 && (
            <p className="max-w-3xl text-muted-foreground">
              {several.length
                ? `${listOf(once)} ${once.length === 1 ? "was" : "were each"} tried in one experiment so far.`
                : "Each model was tried in one experiment so far. With a second one, this shows how its score changes."}
            </p>
          )}
        </>
      )}
    </ChartPanel>
  );
}
