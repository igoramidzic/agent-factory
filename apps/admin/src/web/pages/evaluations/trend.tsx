import type { Contender, PastScore } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Link } from "react-router";
import { ChartPanel } from "@/components/chart-panel";
import { LINK } from "@/components/code";
import { ContenderName } from "@/components/evaluation-bits";
import { Plot } from "@/components/plot";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { formatDate, formatNumber, formatShort, listOf } from "@/lib/format";
import { to } from "@/lib/links";
import { contenderKey, namesOf } from "@/lib/review-evaluations/names";
import { differenceOf, runsOf, tokensOf } from "@/lib/review-evaluations/results";
import { inOrder, zoomed } from "@/lib/scale";
import { cn, grouped } from "@/lib/utils";

type Past = Json<PastScore>;

const dayOf = ({ at }: Past) => formatDate(at, { year: "numeric" });

/** The scores of each model, one for each evaluation. */
export function Trend({ past, inUse }: { past: Past[]; inUse: Contender | null }) {
  const last = (scores: Past[]) => scores.at(-1)!;
  const rows = [...grouped(past, contenderKey).values()].sort((a, b) =>
    last(b).at.localeCompare(last(a).at),
  );
  // A single score is in the ranking. There is nothing to see of it over time.
  const several = rows.filter((mine) => mine.length > 1);
  const name = namesOf(rows.map(last));
  const once = rows.filter((mine) => mine.length === 1).map((mine) => name(mine[0]!));
  // All have the same one, so that the models can be compared.
  const y = { ...zoomed(several.flat().map(({ score }) => score)), title: "Score" };
  return (
    <ChartPanel
      title="Scores over time"
      description="Each square is one evaluation, from the oldest to the newest. The bar through it shows how far the score could be off by chance. A line joins evaluations that can be compared."
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>Evaluation</Column>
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
              <Row key={`${score.evaluation} ${contenderKey(score)}`}>
                <Cell>
                  <Link to={to.evaluation(score.evaluation)} className={LINK}>
                    {score.name || dayOf(score)}
                  </Link>
                  {score.name && <p className="text-muted-foreground">{dayOf(score)}</p>}
                </Cell>
                <Cell>
                  <ContenderName contender={score} among={past} />
                </Cell>
                <Cell className={cn(NUMBER, "whitespace-nowrap")}>
                  {Math.round(score.score.value)}
                  <span className="text-muted-foreground">
                    {" "}
                    ({Math.round(score.score.low)}–{Math.round(score.score.high)})
                  </span>
                </Cell>
                <Cell className={NUMBER}>{score.cases}</Cell>
                <Cell className={NUMBER}>{formatShort(tokensOf(score))}</Cell>
                <Cell className="text-muted-foreground">
                  {score.judge && modelName(score.judge)}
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
            <ul className={cn("grid gap-8 sm:grid-cols-2", several.length > 2 && "lg:grid-cols-3")}>
              {several.map((mine) => (
                <li
                  key={contenderKey(mine[0]!)}
                  className="grid grid-cols-[minmax(0,1fr)] content-between gap-3"
                >
                  <h3>
                    <ContenderName contender={mine[0]!} among={past} inUse={inUse} />
                  </h3>
                  <Plot
                    name={`Scores of ${name(mine[0]!)} over time`}
                    x={{ ...inOrder(mine.map(({ at }) => Date.parse(at))), title: "" }}
                    y={y}
                    height={192}
                    lines={runsOf(mine).map((run) =>
                      run.map((past) => ({ x: mine.indexOf(past), y: past.score.value })),
                    )}
                    dots={mine.map((past, index) => ({
                      x: index,
                      y: past.score.value,
                      low: past.score.low,
                      high: past.score.high,
                      above: String(Math.round(past.score.value)),
                      name: [past.name, dayOf(past)].filter(Boolean).join(", "),
                      facts: [
                        {
                          value: String(Math.round(past.score.value)),
                          label: `or between ${Math.round(past.score.low)} and ${Math.round(past.score.high)}`,
                        },
                        {
                          value: formatShort(tokensOf(past)),
                          label: "tokens a review",
                        },
                        { value: formatNumber(past.cases), label: "pull requests" },
                        ...(past.differs.length
                          ? [{ value: "Not to be compared", label: `with ${differenceOf(past)}` }]
                          : []),
                      ],
                      to: to.evaluation(past.evaluation),
                    }))}
                  />
                </li>
              ))}
            </ul>
          )}
          {once.length > 0 && (
            <p className="max-w-3xl text-muted-foreground">
              {several.length
                ? `${listOf(once)} ${once.length === 1 ? "was" : "were each"} tried in one evaluation so far.`
                : "Each model was tried in one evaluation so far. With a second one, this shows how its score changes."}
            </p>
          )}
        </>
      )}
    </ChartPanel>
  );
}
