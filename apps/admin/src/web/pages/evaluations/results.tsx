import { CheckIcon, CircleCheckIcon, OctagonXIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { EvaluationCase, EvaluationDetail, TrialCell } from "@af/admin-api";
import { LINK } from "@/components/code";
import { Segments } from "@/components/filters";
import { Fold } from "@/components/fold";
import { Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { SeverityMark } from "@/components/review-bits";
import { State, TONES } from "@/components/state";
import type { Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import {
  ALL_CASE_OUTCOMES,
  BUG_GROUPS,
  CASE_OUTCOMES,
  PROBLEMS,
  type CaseOutcome,
} from "@/lib/review-evaluations/words";
import { cn, grouped } from "@/lib/utils";
import type { Word } from "@/lib/words";
import { Legend, Requests } from "./matrix";

type Detail = Json<EvaluationDetail>;
type Case = Json<EvaluationCase>;
type Trial = Json<TrialCell>;
type Bug = Detail["sought"][number];

/** With no more lines than this in all, there is nothing to fold away. */
const FEW = 10;

/** Which groups are open. It stands in the address, so that they still are when somebody comes back. */
function useOpen(few: boolean) {
  const filters = useFilters();
  const chosen = filters.get("open")?.split(",");
  const isOpen = (id: string) => chosen?.includes(id) ?? few;
  const toggle = (all: string[], id: string, open: boolean) => {
    const after = all.filter((one) => (one === id ? open : isOpen(one)));
    filters.set({ open: after.join() || "none" }, { replace: true });
  };
  return { filters, isOpen, toggle };
}

/**
 * What came of the reviews, by what matters to whoever reads it: which kinds of problems it catches.
 * Behind each kind are its bugs, and behind each bug is the review. Or by how the reviews went.
 */
export function Results({
  evaluation: { state, sought },
  cases,
  cells,
}: {
  evaluation: Detail;
  cases: Case[];
  cells: Trial[];
}) {
  const { filters } = useOpen(false);
  const problems = problemsOf(sought, cases, cells, state === "running");
  const byProblem = problems.length > 0 && filters.get("by") !== "review";
  return (
    <Section
      title="What it caught and what it missed"
      description={
        byProblem
          ? "Open a kind of problem to see each bug, and choose a bug to see the review."
          : "Open a group and choose a result to see what the model said, and to correct a grade."
      }
      actions={
        problems.length > 0 && (
          <Segments
            label="What the results are grouped by"
            options={[
              { value: "problem", label: "By kind of problem" },
              { value: "review", label: "By how the review went" },
            ]}
            value={byProblem ? "problem" : "review"}
            onChange={(by) =>
              filters.set({ by: by === "review" ? by : undefined, open: undefined })
            }
          />
        )
      }
    >
      {byProblem ? <Problems problems={problems} /> : <Outcomes cases={cases} cells={cells} />}
    </Section>
  );
}

/** What a model that is tried as a judge made of each pull request. */
export const Gradings = ({ cases, cells }: { cases: Case[]; cells: Trial[] }) => (
  <Section
    title="Every pull request"
    description="How many findings on each it graded right. Open a group and choose one to see them."
  >
    <Outcomes cases={cases} cells={cells} judging />
  </Section>
);

/** A bug that was to be found, or a change on which there was nothing to say. */
interface Line {
  id: string;
  title: string;
  about: ReactNode;
  tries: { trial: string; repeat: number; right: boolean }[];
}
interface Problem {
  id: string;
  label: string;
  text: string;
  /** What is said of a line that went well, and of one that did not. */
  words: { right: Word; wrong: Word };
  lines: Line[];
  /** Over all tries. */
  right: number;
  of: number;
}

const FOUND = {
  right: { label: "Found", icon: CircleCheckIcon, tone: "good" },
  wrong: { label: "Missed", icon: OctagonXIcon, tone: "bad" },
} satisfies Problem["words"];
const QUIET = {
  right: { label: "No false alarm", icon: CircleCheckIcon, tone: "good" },
  wrong: { label: "False alarm", icon: OctagonXIcon, tone: "bad" },
} satisfies Problem["words"];
const GRAVEST: Bug["severity"][] = ["high", "medium", "low"];

const shareIn = (tries: Line["tries"]) => tries.filter(({ right }) => right).length / tries.length;
const inAll = (lines: Line[]) => {
  const tries = lines.flatMap(({ tries }) => tries);
  return { lines, right: tries.filter(({ right }) => right).length, of: tries.length };
};

function problemsOf(sought: Bug[], cases: Case[], cells: Trial[], running: boolean): Problem[] {
  const titles = new Map(cases.map(({ id, title }) => [id, title]));
  const kinds = grouped(sought, ({ kind }) => kind);
  const found = (Object.keys(PROBLEMS) as Bug["kind"][]).flatMap((kind): Problem[] => {
    const lines = (kinds.get(kind) ?? [])
      .toSorted((a, b) => GRAVEST.indexOf(a.severity) - GRAVEST.indexOf(b.severity))
      .map(({ caseId, id, title, severity, tries }) => ({
        id: `${caseId} ${id}`,
        title,
        about: (
          <>
            <SeverityMark severity={severity} />
            <span>In “{titles.get(caseId) ?? caseId}”</span>
          </>
        ),
        tries: tries.map(({ trial, repeat, found }) => ({ trial, repeat, right: found })),
      }))
      // What it missed comes first.
      .sort((a, b) => shareIn(a.tries) - shareIn(b.tries));
    if (!lines.length) return [];
    const label = BUG_GROUPS.kind.names[kind];
    return [{ id: kind, label, text: PROBLEMS[kind], words: FOUND, ...inAll(lines) }];
  });
  // While it runs they stay where they are, so that none moves away under the mouse.
  if (!running) found.sort((a, b) => a.right / a.of - b.right / b.of);

  const over = cells.filter(
    ({ status, reason, planted }) => status === "done" && !reason && !planted,
  );
  const clean = [...grouped(over, ({ caseId }) => caseId)]
    .map(([id, tries]) => ({
      id,
      title: titles.get(id) ?? id,
      about: null,
      tries: tries.map(({ id, repeat, verdicts }) => ({
        trial: id,
        repeat,
        right: !verdicts.false,
      })),
    }))
    .sort((a, b) => shareIn(a.tries) - shareIn(b.tries));
  if (clean.length)
    found.push({
      id: "clean",
      label: "Changes with nothing wrong",
      text: "Here a good review raises no false alarm.",
      words: QUIET,
      ...inAll(clean),
    });
  return found;
}

function Problems({ problems }: { problems: Problem[] }) {
  const lines = problems.reduce((sum, { lines }) => sum + lines.length, 0);
  const { isOpen, toggle } = useOpen(lines <= FEW);
  const ids = problems.map(({ id }) => id);
  return (
    <Panel className="divide-y">
      {problems.map(({ id, label, text, words, lines, right, of }) => (
        <Fold
          key={id}
          open={isOpen(id)}
          onOpenChange={(open) => toggle(ids, id, open)}
          title={
            <>
              <span className="block font-medium">{label}</span>
              <span className="block text-muted-foreground">{text}</span>
            </>
          }
          aside={
            <span className="flex items-center gap-4">
              <span aria-hidden="true" className="h-2 w-40 bg-foreground/10 max-md:hidden">
                <span
                  className="block h-full bg-foreground/70"
                  style={{ width: `${(100 * right) / of}%` }}
                />
              </span>
              <span className="min-w-24 text-right">
                <span className="font-medium text-foreground">
                  {formatNumber(right)} of {formatNumber(of)}
                </span>{" "}
                {words === FOUND ? "found" : "right"}
              </span>
            </span>
          }
        >
          <ul className="divide-y border-t bg-muted/30">
            {lines.map((line) => (
              <Result key={line.id} line={line} words={words} />
            ))}
          </ul>
        </Fold>
      ))}
    </Panel>
  );
}

function Result({ line: { title, about, tries }, words }: { line: Line; words: Problem["words"] }) {
  const right = tries.filter(({ right }) => right).length;
  // The one that shows what went wrong, if one did.
  const shown = tries.find(({ right }) => !right) ?? tries[0]!;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1.5 py-2.5 pr-4 pl-10">
      <div className="min-w-60 flex-1">
        <Link to={to.trial(shown.trial)} className={cn(LINK, "[overflow-wrap:anywhere]")}>
          <Prose>{title}</Prose>
        </Link>
        {about && (
          <p className="flex flex-wrap gap-x-3 text-muted-foreground [overflow-wrap:anywhere]">
            {about}
          </p>
        )}
      </div>
      {tries.length > 1 ? (
        <span className="flex flex-wrap items-center gap-1">
          <span className="mr-2 text-muted-foreground tabular-nums">
            {words === FOUND ? "Found" : "Right"} in {right} of {tries.length}
          </span>
          {tries.map((one) => (
            <TryLink key={one.trial} one={one} title={title} words={words} />
          ))}
        </span>
      ) : (
        <State word={words[shown.right ? "right" : "wrong"]} />
      )}
    </li>
  );
}

function TryLink({
  one: { trial, repeat, right },
  title,
  words,
}: {
  one: Line["tries"][number];
  title: string;
  words: Problem["words"];
}) {
  const { label, tone } = words[right ? "right" : "wrong"];
  const Icon = right ? CheckIcon : XIcon;
  const text = `${title}, try ${repeat}: ${label}`;
  return (
    <Link
      to={to.trial(trial)}
      aria-label={text}
      title={text}
      className="flex h-6 min-w-9 items-center justify-center ring-1 ring-foreground/15 outline-none ring-inset hover:ring-2 hover:ring-foreground/60 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon aria-hidden="true" className={cn("size-3.5", TONES[tone])} />
    </Link>
  );
}

/** How all tries on one pull request went. */
function outcomeOf({ bugs }: Case, tries: Trial[]): CaseOutcome {
  if (tries.some(({ status }) => status === "waiting" || status === "running")) return "open";
  if (tries.some(({ status, reason }) => status === "failed" || reason)) return "without";
  if (tries.some(({ agreed }) => agreed))
    return tries.every(({ agreed }) => !agreed || agreed.count === agreed.of)
      ? "agreed"
      : "mistakes";
  if (!bugs) return tries.some(({ verdicts }) => verdicts.false) ? "alarm" : "quiet";
  if (tries.every(({ found }) => found >= bugs)) return "all";
  return tries.some(({ found }) => found) ? "some" : "none";
}

/** The pull requests by how it did on them, the worst first. */
function Outcomes({
  cases,
  cells,
  judging = false,
}: {
  cases: Case[];
  cells: Trial[];
  judging?: boolean;
}) {
  const { isOpen, toggle } = useOpen(cases.length <= FEW);
  const tries = grouped(cells, ({ caseId }) => caseId);
  const groups = grouped(cases, (test) => outcomeOf(test, tries.get(test.id) ?? []));
  const had = ALL_CASE_OUTCOMES.filter((outcome) => groups.has(outcome));
  return (
    <>
      <Legend judging={judging} />
      <Panel className="divide-y">
        {had.map((outcome) => {
          const mine = groups.get(outcome)!;
          return (
            <Fold
              key={outcome}
              open={isOpen(outcome)}
              onOpenChange={(open) => toggle(had, outcome, open)}
              title={
                <State word={CASE_OUTCOMES[outcome]} className="font-medium">
                  {CASE_OUTCOMES[outcome].label}
                </State>
              }
              aside={count(mine.length, "pull request")}
            >
              <div className="border-t bg-muted/30 pl-6">
                <Requests cases={mine} cells={mine.flatMap(({ id }) => tries.get(id) ?? [])} />
              </div>
            </Fold>
          );
        })}
      </Panel>
    </>
  );
}
