import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  Clock3Icon,
  OctagonXIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router";
import type { EvaluationCase, TrialCell } from "@af/admin-api";
import { LINK } from "@/components/code";
import { shadeOf } from "@/components/evaluation-bits";
import { Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { grouped } from "@/lib/evaluations";
import { count, formatDuration, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { reasonWords } from "@/lib/words";

type Trial = Json<TrialCell>;

/** Each pull request. Each square is one try, and leads to what the model said or graded. */
export function Matrix({
  title,
  description,
  cases,
  cells,
  judging = false,
}: {
  title: string;
  description?: string;
  cases: Json<EvaluationCase>[];
  cells: Trial[];
  /** The model graded findings that were there, and found none itself. */
  judging?: boolean;
}) {
  const several = new Set(cases.map(({ codebase }) => codebase)).size > 1;
  const again = cells.some(({ repeat }) => repeat > 1);
  const tries = grouped(cells, ({ caseId }) => caseId);
  return (
    <Section
      title={title}
      description={description}
      actions={
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="flex">
              {[0, 1, 2, 3].map((found) => (
                <span
                  key={found}
                  className={cn(
                    "size-3 ring-1 ring-foreground/15 ring-inset",
                    shadeOf({ count: found, of: 3 }),
                  )}
                />
              ))}
            </span>
            {judging ? "None to all right" : "No to all bugs found"}
          </li>
          <li className="flex items-center gap-1.5">
            <OctagonXIcon aria-hidden="true" className="size-3.5 text-negative" />
            {judging ? "Mistakes" : "False alarms"}
          </li>
        </ul>
      }
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column>Pull request</Column>
              <Column>{again ? "Tries" : "Result"}</Column>
              <Column
                className={NUMBER}
                title={again ? "Half of the tries took this long, or less" : undefined}
              >
                Time
              </Column>
            </Row>
          </Head>
          <Body>
            {cases.map((test, index) => (
              <Fragment key={test.id}>
                {several && test.codebase !== cases[index - 1]?.codebase && (
                  <Row className="bg-muted/50 hover:bg-muted/50">
                    <th
                      scope="rowgroup"
                      colSpan={3}
                      className="px-4 py-2 font-normal text-muted-foreground"
                    >
                      {test.codebase}
                    </th>
                  </Row>
                )}
                <Row>
                  <Cell className="min-w-44">
                    <Link to={to.test(test.id)} className={LINK}>
                      {test.title}
                    </Link>
                    <p className="text-muted-foreground">
                      {formatNumber(test.lines)} lines,{" "}
                      {test.bugs ? count(test.bugs, "bug") : "no bug"}
                      {test.changed && ", since changed"}
                    </p>
                  </Cell>
                  <Cell>
                    <span className="flex flex-wrap gap-1">
                      {tries.get(test.id)?.map((cell) => (
                        <Try key={cell.id} trial={cell} bugs={test.bugs} />
                      ))}
                    </span>
                  </Cell>
                  <Cell className={cn(NUMBER, "whitespace-nowrap")}>
                    {test.seconds === null ? "–" : formatDuration(1000 * test.seconds)}
                  </Cell>
                </Row>
              </Fragment>
            ))}
          </Body>
        </Table>
      </Panel>
    </Section>
  );
}

const ICONS: Partial<Record<Trial["status"], { icon: LucideIcon; className: string }>> = {
  waiting: { icon: Clock3Icon, className: "text-muted-foreground/60" },
  running: {
    icon: ActivityIcon,
    className: "animate-breathe text-info motion-reduce:animate-none",
  },
  failed: { icon: CircleAlertIcon, className: "text-warning" },
};

function sentenceOf({ status, reason, found, verdicts, agreed }: Trial, bugs: number): string {
  if (status === "waiting") return "waits for its turn";
  if (status === "running") return "is running";
  if (status === "failed") return `failed. ${reason ? reasonWords(reason).label : ""}`;
  if (reason) return `came to no result. ${reasonWords(reason).label}`;
  if (agreed) return `graded ${agreed.count} of ${count(agreed.of, "finding")} right`;
  return [
    bugs ? `found ${found} of ${count(bugs, "bug")}` : "there is no bug to find",
    verdicts.false ? count(verdicts.false, "false alarm") : "no false alarm",
  ].join(", ");
}

function Try({ trial, bugs }: { trial: Trial; bugs: number }) {
  const { id, status, reason, verdicts, repeat, agreed, seconds } = trial;
  // For a judge it is the findings that it graded right, and those that it did not.
  const { count: found, of } = agreed ?? { count: trial.found, of: bugs };
  const wrong = agreed ? of - found : verdicts.false;
  const took =
    seconds === null ? "" : `, ${reason ? "after" : "in"} ${formatDuration(1000 * seconds)}`;
  const sentence = `Try ${repeat}: ${sentenceOf(trial, bugs)}${took}`;
  const other = ICONS[status];
  return (
    <Link
      to={to.trial(id)}
      aria-label={sentence}
      title={sentence}
      className={cn(
        "relative z-10 flex h-6 min-w-9 items-center justify-center gap-1 px-1.5 text-[0.8125rem] tabular-nums ring-1 ring-foreground/15 outline-none ring-inset hover:ring-2 hover:ring-foreground/60 focus-visible:ring-2 focus-visible:ring-ring",
        status === "done" && !reason && shadeOf({ count: found, of }),
      )}
    >
      {other ? (
        <other.icon aria-hidden="true" className={cn("size-3.5", other.className)} />
      ) : reason ? (
        <CircleAlertIcon aria-hidden="true" className="size-3.5 text-warning" />
      ) : of ? (
        `${found}/${of}`
      ) : (
        !wrong && <CheckIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
      )}
      {status === "done" && !reason && wrong > 0 && (
        <span className="-my-px -mr-1 flex h-5 items-center gap-0.5 bg-card px-1 text-negative">
          <OctagonXIcon aria-hidden="true" className="size-3" />
          {wrong}
        </span>
      )}
    </Link>
  );
}
