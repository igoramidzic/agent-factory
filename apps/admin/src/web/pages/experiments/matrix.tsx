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
import type { Contender, ExperimentCase, TrialCell } from "@af/admin-api";
import { LINK } from "@/components/code";
import { shadeOf } from "@/components/experiment-bits";
import { Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import type { Json } from "@/lib/api";
import { contenderKey, namesOf } from "@/lib/experiments";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { reasonWords } from "@/lib/words";

type Trial = Json<TrialCell>;

/** Each pull request with each model. Each square is one try, and leads to what the model said. */
export function Matrix({
  title,
  description,
  models,
  cases,
  cells,
}: {
  title: string;
  description?: string;
  /** In the order of the ranking. */
  models: Contender[];
  cases: Json<ExperimentCase>[];
  cells: Trial[];
}) {
  const name = namesOf(models);
  const several = new Set(cases.map(({ codebase }) => codebase)).size > 1;
  const tries = new Map<string, Trial[]>();
  for (const cell of cells) {
    const key = `${cell.caseId} ${contenderKey(cell)}`;
    tries.set(key, [...(tries.get(key) ?? []), cell]);
  }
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
            No to all bugs found
          </li>
          <li className="flex items-center gap-1.5">
            <OctagonXIcon aria-hidden="true" className="size-3.5 text-negative" />
            False alarms
          </li>
        </ul>
      }
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column>Pull request</Column>
              {models.map((model) => (
                <Column
                  key={contenderKey(model)}
                  className="max-w-36 font-mono text-[0.8125rem] whitespace-normal [overflow-wrap:anywhere]"
                >
                  {name(model)}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {cases.map((test, index) => (
              <Fragment key={test.id}>
                {several && test.codebase !== cases[index - 1]?.codebase && (
                  <Row className="bg-muted/50 hover:bg-muted/50">
                    <th
                      scope="rowgroup"
                      colSpan={models.length + 1}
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
                  {models.map((model) => (
                    <Cell key={contenderKey(model)}>
                      <span className="flex flex-wrap gap-1">
                        {tries.get(`${test.id} ${contenderKey(model)}`)?.map((cell) => (
                          <Try key={cell.id} trial={cell} name={name(cell)} bugs={test.bugs} />
                        ))}
                      </span>
                    </Cell>
                  ))}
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

function sentenceOf({ status, reason, found, verdicts }: Trial, bugs: number): string {
  if (status === "waiting") return "waits for its turn";
  if (status === "running") return "is running";
  if (status === "failed") return `failed. ${reason ? reasonWords(reason).label : ""}`;
  if (reason) return `came to no result. ${reasonWords(reason).label}`;
  return [
    bugs ? `found ${found} of ${count(bugs, "bug")}` : "there is no bug to find",
    verdicts.false ? count(verdicts.false, "false alarm") : "no false alarm",
  ].join(", ");
}

function Try({ trial, name, bugs }: { trial: Trial; name: string; bugs: number }) {
  const { id, status, reason, found, verdicts, repeat } = trial;
  const sentence = `${name}, try ${repeat}: ${sentenceOf(trial, bugs)}`;
  const other = ICONS[status];
  return (
    <Link
      to={to.trial(id)}
      aria-label={sentence}
      title={sentence}
      className={cn(
        "relative z-10 flex h-6 min-w-9 items-center justify-center gap-1 px-1.5 text-[0.8125rem] tabular-nums ring-1 ring-foreground/15 outline-none ring-inset hover:ring-2 hover:ring-foreground/60 focus-visible:ring-2 focus-visible:ring-ring",
        status === "done" && !reason && shadeOf({ count: found, of: bugs }),
      )}
    >
      {other ? (
        <other.icon aria-hidden="true" className={cn("size-3.5", other.className)} />
      ) : reason ? (
        <CircleAlertIcon aria-hidden="true" className="size-3.5 text-warning" />
      ) : bugs ? (
        `${found}/${bugs}`
      ) : (
        !verdicts.false && (
          <CheckIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
        )
      )}
      {status === "done" && verdicts.false > 0 && (
        <span className="-my-px -mr-1 flex h-5 items-center gap-0.5 bg-card px-1 text-negative">
          <OctagonXIcon aria-hidden="true" className="size-3" />
          {verdicts.false}
        </span>
      )}
    </Link>
  );
}
