import type { Failures } from "@af/admin-api";
import { Bars, Durations, type Part } from "@/components/bars";
import { Breakdown, Causes } from "@/components/breakdown";
import { Change, ShareChange } from "@/components/change";
import { Model } from "@/components/chat-bits";
import { Choice, FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import type { Series } from "@/components/timeline";
import { Ago } from "@/components/time";
import { address, useApi, type Json } from "@/lib/api";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { calendar, MONTH, timeOf, TIMES } from "@/lib/periods";
import { COMMAND_FAILURES, FAILURES } from "@/lib/words";

type Data = Json<Failures>;
type Period = Data["periods"][number];

/** What goes wrong with the chats, since when, and how long people wait. */
export function ChatFailuresPage() {
  const filters = useFilters();
  const query = useApi<Failures>("/chats/failures", timeOf(filters, MONTH), { every: 60_000 });
  return (
    <Page title="Failures">
      <PageHeader
        title="Failures"
        description="Which answers of the chats failed and why, whether it gets better or worse, and how long people wait. The small bars show when each cause came up."
      />
      <OfArea area="chats">
        <FilterRow>
          <Choice
            filters={filters}
            name="time"
            label="How far back"
            options={TIMES}
            standard={MONTH}
          />
        </FilterRow>
        <Loaded query={query}>
          {(data) =>
            data.totals.answered + data.totals.failed + data.totals.stopped ? (
              <Report data={data} />
            ) : (
              <Panel>
                <Nothing>No answer ended in this time.</Nothing>
              </Panel>
            )
          }
        </Loaded>
      </OfArea>
    </Page>
  );
}

const time = (milliseconds: number | null) =>
  milliseconds === null ? "–" : formatDuration(milliseconds);
/** Whoever stopped an answer did not see it fail. */
const failedOf = ({ answered, failed }: { answered: number; failed: number }) => ({
  count: failed,
  of: answered + failed,
});

const FAILED: Part<Period>[] = [
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];
const WHOLE: Series<Period>[] = [
  { label: "Half within", value: ({ total }) => total.half, className: "bg-chart-1" },
  { label: "19 of 20 within", value: ({ total }) => total.most, className: "bg-chart-3" },
];
const FIRST_WORDS: Series<Period>[] = [
  { label: "Half within", value: ({ first }) => first.half, className: "bg-chart-1" },
  { label: "19 of 20 within", value: ({ first }) => first.most, className: "bg-chart-3" },
];

function Report({ data }: { data: Data }) {
  const { unit, periods, totals, before, reasons, models, commands, pushes } = data;
  const share = failedOf(totals);
  const during = calendar(unit);
  const worst = Math.max(
    0.01,
    ...models.map((model) => failedOf(model)).map(({ count, of }) => count / (of || 1)),
  );
  return (
    <>
      <Stats>
        <Stat
          label="Failed"
          value={formatShare(share.count, share.of)}
          to={address(to.chats, { outcome: "failed" })}
          hint={
            <>
              {formatNumber(share.count)} of {count(share.of, "answer")}
              <ShareChange now={share} before={failedOf(before)} better="down" />
            </>
          }
        />
        <Stat
          label="People who saw one fail"
          value={formatNumber(totals.people)}
          hint={<Change now={totals.people} before={before.people} />}
        />
        <Stat
          label="First words after"
          value={time(totals.first.half)}
          hint={<Speed now={totals.first} before={before.first} />}
        />
        <Stat
          label="Whole answer after"
          value={time(totals.total.half)}
          hint={<Speed now={totals.total} before={before.total} />}
        />
        <Stat
          label="Waited for a place"
          value={time(totals.queue.half)}
          hint={<Speed now={totals.queue} before={before.queue} />}
        />
      </Stats>
      <Bars
        title="Answers that failed"
        description={
          totals.stopped > 0 &&
          `People stopped ${formatShort(totals.stopped)} more themselves, which are not in here.`
        }
        rows={periods}
        parts={FAILED}
        {...during}
        more={[
          { label: "Answered", value: ({ answered }) => formatNumber(answered) },
          {
            label: "Share that failed",
            value: (period) => formatShare(period.failed, failedOf(period).of),
          },
        ]}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Causes
            title="Why answers failed"
            none="No answer failed in this time."
            rows={reasons.map(({ kind, count: times, periods, people, lastAt }) => ({
              ...FAILURES[kind],
              count: times,
              periods,
              more: (
                <>
                  {count(people, "person", "people")}, last <Ago at={lastAt} />
                </>
              ),
            }))}
          />
          <Breakdown
            title="By model"
            description="The share of the answers that failed."
            rows={models.map((model) => {
              const { count: failed, of } = failedOf(model);
              return {
                key: model.model ?? "",
                label: <Model model={model.model} />,
                hint:
                  model.total.half === null
                    ? count(of, "answer")
                    : `${count(of, "answer")}, half within ${time(model.total.half)}`,
                share: failed / (of || 1) / worst,
                value: formatShare(failed, of),
                className: "bg-negative",
              };
            })}
          />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Causes
            title="Commands that could not run"
            none={
              commands.count
                ? commands.count === 1
                  ? "The one command could run."
                  : `All ${formatNumber(commands.count)} commands could run.`
                : "No chat ran a command in this time."
            }
            rows={commands.failures.map(({ failure, count, periods }) => ({
              ...(COMMAND_FAILURES[failure] ?? { label: failure, text: "" }),
              count,
              periods,
            }))}
            below={
              commands.failures.length > 0 && (
                <>
                  {count(commands.count, "command")} in all. Half of them started within{" "}
                  {time(commands.wait.half)}, and 19 of 20 within {time(commands.wait.most)}.
                </>
              )
            }
          />
          <Pushes pushes={pushes} />
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <Durations
          title="Until the first words"
          description="From the message to the first words of the answer."
          rows={periods}
          parts={FIRST_WORDS}
          {...during}
        />
        <Durations
          title="Until the whole answer"
          description="From the message to the end of the answer, with all that the agent does for it."
          rows={periods}
          parts={WHOLE}
          {...during}
        />
      </div>
    </>
  );
}

function Speed({ now, before }: { now: Data["totals"]["total"]; before: Data["totals"]["total"] }) {
  return (
    <>
      {now.most !== null && `19 of 20 within ${time(now.most)}`}
      {before.half !== null && <span className="block">{time(before.half)} before</span>}
    </>
  );
}

function Pushes({ pushes: { published, blocked, uncertain } }: { pushes: Data["pushes"] }) {
  const all = published + blocked + uncertain;
  if (!all) return null;
  return (
    <Breakdown
      title="Changes that chats pushed"
      rows={[
        { key: "published", label: "Arrived", count: published, className: "bg-chart-1" },
        {
          key: "blocked",
          label: "Refused",
          hint: "By the code host or by the write policy.",
          count: blocked,
          className: "bg-negative",
        },
        {
          key: "uncertain",
          label: "Not known",
          hint: "The connection broke, and nobody can tell whether it arrived.",
          count: uncertain,
          className: "bg-chart-3",
        },
      ].map(({ count, ...row }) => ({ ...row, share: count / all, value: formatNumber(count) }))}
    />
  );
}
