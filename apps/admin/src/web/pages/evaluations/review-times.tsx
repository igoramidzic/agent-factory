import type { Contender, ModelResult, TimeResult } from "@af/admin-api";
import { ContenderName } from "@/components/evaluation-bits";
import { Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { capital, count, formatDuration } from "@/lib/format";
import { contenderKey } from "@/lib/review-evaluations/names";
import { linesIn, timedIn } from "@/lib/review-evaluations/results";

const lasted = (seconds: number) => formatDuration(1000 * seconds);

/**
 * How long each model takes for changes of each size. One time for all would say more about which
 * pull requests it had than about the model.
 */
export function ReviewTimes({
  results,
  inUse,
}: {
  results: Json<ModelResult>[];
  inUse?: Contender | null;
}) {
  const timed = results.filter(({ times }) => times?.length);
  const sizes = timedIn(timed);
  if (!sizes.length) return null;
  const several = timed.length > 1;
  return (
    <Section
      title="How long a review takes"
      description="By how many lines the pull request changes. The large number is the time within which half of the reviews are done. The time of the judge is not in it."
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              {several && <Column>Model</Column>}
              {sizes.map((size) => (
                <Column key={size.from}>{capital(linesIn(size))}</Column>
              ))}
            </Row>
          </Head>
          <Body>
            {timed.map((result) => (
              <Row key={contenderKey(result)}>
                {several && (
                  <Cell>
                    <ContenderName contender={result} among={timed} inUse={inUse} />
                  </Cell>
                )}
                {sizes.map(({ from }) => {
                  const time = result.times!.find((one) => one.from === from);
                  return (
                    <Cell key={from} className="whitespace-nowrap tabular-nums">
                      {time ? <Time time={time} /> : "–"}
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

function Time({ time: { median, most, longest, reviews } }: { time: TimeResult }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-sm font-semibold">{lasted(median)}</span>
      <span className="grid text-[0.75rem] text-muted-foreground">
        {most !== null && <span>9 of 10 within {lasted(most)}</span>}
        {reviews > 1 && <span>Longest {lasted(longest)}</span>}
        <span>{count(reviews, "review")}</span>
      </span>
    </div>
  );
}
