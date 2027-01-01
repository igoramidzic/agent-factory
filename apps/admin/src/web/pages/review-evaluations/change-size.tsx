import type { Contender, ModelResult } from "@af/admin-api";
import { ChartPanel } from "@/components/chart-panel";
import { ShareOf } from "@/components/evaluations/numbers";
import { Plot, type Dot } from "@/components/plot";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { contenderKey, namesOf } from "@/lib/review-evaluations/names";
import { handledBy } from "@/lib/review-evaluations/results";
import { manifold, PERCENT } from "@/lib/scale";
import { cn } from "@/lib/utils";
import { ContenderName } from "./names";
import { formatRate } from "./score";

type Result = Json<ModelResult>;
type Size = Result["sizes"][number];

const foundIn = ({ bugs }: Size) => (100 * bugs.count) / bugs.of;
const pointsOf = ({ sizes }: Result) => sizes.map((size) => ({ x: size.lines, y: foundIn(size) }));
/** Whether the model was given only a part of the change. */
const isCut = ({ shown }: Size) => shown !== null && shown < 1;

const dotOf = (size: Size): Dot => ({
  x: size.lines,
  y: foundIn(size),
  open: isCut(size),
  name: `${formatNumber(size.lines)} changed lines`,
  facts: [
    { value: `${size.bugs.count} of ${size.bugs.of}`, label: "bugs found" },
    { value: formatRate(size.falseAlarms), label: "false alarms a review" },
    { value: formatShort(size.tokens.input + size.tokens.output), label: "tokens a review" },
    ...(isCut(size)
      ? [{ value: formatShare(size.shown!, 1), label: "of the change was given to it" }]
      : []),
  ],
});

/**
 * How much less each model finds when the same bugs are in a bigger change. Each has a chart of its
 * own, with the others behind it, so that no colour has to tell them apart.
 */
export function ChangeSize({ results, inUse }: { results: Result[]; inUse?: Contender | null }) {
  const tried = results.filter(({ sizes }) => sizes.length);
  if (!tried.length) return null;
  const name = namesOf(tried);
  const all = tried.flatMap(({ sizes }) => sizes);
  const x = { ...manifold(all.map(({ lines }) => lines)), title: "Changed lines" };
  const y = { ...PERCENT, title: "Bugs found" };
  return (
    <ChartPanel
      title={`How big a change ${results.length > 1 ? "they" : "it"} can handle`}
      description="The same bugs each time, in a change that gets larger."
      legend={
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {tried.length > 1 && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-px w-4 bg-chart-3" />
              The other models
            </li>
          )}
          {all.some(isCut) && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 border-2 border-chart-1" />
              Too big to be read in full: auto review gave it only the first files
            </li>
          )}
        </ul>
      }
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>Model</Column>
              <Column className={NUMBER}>Changed lines</Column>
              <Column>Bugs found</Column>
              <Column className={NUMBER}>False alarms</Column>
              <Column className={NUMBER}>Tokens</Column>
              <Column className={NUMBER}>Time</Column>
              <Column className={NUMBER}>Given to it</Column>
            </Row>
          </Head>
          <Body>
            {tried.flatMap((result) =>
              result.sizes.map((size) => (
                <Row key={`${contenderKey(result)} ${size.step}`}>
                  <Cell>
                    <ContenderName contender={result} among={tried} />
                  </Cell>
                  <Cell className={NUMBER}>{formatNumber(size.lines)}</Cell>
                  <Cell>
                    <ShareOf share={size.bugs} />
                  </Cell>
                  <Cell className={NUMBER}>{formatRate(size.falseAlarms)}</Cell>
                  <Cell className={NUMBER}>
                    {formatShort(size.tokens.input + size.tokens.output)}
                  </Cell>
                  <Cell className={cn(NUMBER, "whitespace-nowrap")}>
                    {formatDuration(size.seconds * 1000)}
                  </Cell>
                  <Cell className={NUMBER}>
                    {size.shown === null ? "–" : formatShare(size.shown, 1)}
                  </Cell>
                </Row>
              )),
            )}
          </Body>
        </Table>
      )}
    >
      {() => (
        <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {tried.map((result) => {
            const others = tried.filter((other) => other !== result);
            return (
              <li
                key={contenderKey(result)}
                className="grid grid-cols-[minmax(0,1fr)] content-between gap-3"
              >
                <div>
                  <h3>
                    <ContenderName contender={result} among={tried} inUse={inUse} />
                  </h3>
                  <p className="font-medium">{handledBy(result)}</p>
                </div>
                <Plot
                  name={`Bugs that ${name(result)} finds, by the size of the change`}
                  x={x}
                  y={y}
                  dots={result.sizes.map(dotOf)}
                  lines={[pointsOf(result)]}
                  others={others.map(pointsOf)}
                  height={128}
                />
              </li>
            );
          })}
        </ul>
      )}
    </ChartPanel>
  );
}
