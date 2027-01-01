/** The reports of either evaluator: all that were saved, a new one, and one of them. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ColumnsIcon, FilePlusIcon, SaveIcon, XIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Listed, ReportRef, SavedReport } from "@af/admin-api";
import { ROW_LINK, TEXT_LINK } from "@/components/code";
import { Document, Exports } from "@/components/document";
import { FilterRow, Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Page, Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { Refusal } from "@/components/refusal";
import { TONES } from "@/components/state";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { post, useApi, type Json } from "@/lib/api";
import { dayOf } from "@/lib/evaluations/document";
import { kept, MOST, type Made } from "@/lib/evaluations/reports";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { cn } from "@/lib/utils";

/** An evaluation that a report can be on, with what it has in common with those chosen before. */
interface Subject {
  id: string;
  shared: number;
}
export interface SubjectChoice {
  label: string;
  value: string | null;
  options: Subject[];
  about?: (one: { shared: number }) => string;
  onChange: (id: string) => void;
}
interface Preview {
  evaluations: Subject[];
  chosen: string[];
  content: unknown;
  running: boolean;
  saved: ReportRef[];
}

/** What is not the same in the two evaluators. */
export interface Evaluator {
  /** Where its evaluations are in the API. */
  api: string;
  /** What the tab of the browser adds: "of auto review". */
  of: string;
  to: {
    reports: string;
    report: (id: string) => string;
    write: (...evaluations: string[]) => string;
    evaluation: (id: string) => string;
    begin: string;
  };
  /** Content as the server has it. */
  made: (content: unknown) => Made;
  /** Chooses one evaluation of several. */
  choose: (choice: SubjectChoice) => ReactNode;
  /** What two of them can have in common. */
  unit: string;
  /** What a report on one of them says. */
  says: string;
  /** What else can be done with one that is not saved yet. */
  actions?: (content: unknown) => ReactNode;
}

/** How often a list looks for what others saved. */
const EVERY = 30_000;
/** Reports on one page, as many as the server hands out. */
const LIST = 10;

export function ReportsPage({ evaluator, latest }: { evaluator: Evaluator; latest: ReactNode }) {
  const { api, of, to, says } = evaluator;
  const filters = useFilters();
  const query = useApi<Listed<SavedReport<unknown>>>(
    `${api}/reports`,
    { skip: (filters.page - 1) * LIST },
    { every: EVERY },
  );
  return (
    <Page title="Reports" tab={`Reports ${of}`}>
      <Actions>
        <Button asChild>
          <Link to={to.write()}>
            <FilePlusIcon />
            New report
          </Link>
        </Button>
      </Actions>
      {latest}
      <Loaded query={query}>
        {({ total, rows }) => (
          <Section
            title="Saved reports"
            description="A saved report stays as it is. Nobody can change or delete it, and it keeps its numbers when an evaluation is deleted."
          >
            <Paged
              filters={filters}
              total={total}
              size={LIST}
              shown={rows.length}
              none={
                <div className="grid justify-items-start gap-4 p-4 md:p-6">
                  <div className="grid gap-1">
                    <h3 className="font-medium">There is no report yet</h3>
                    <p className="max-w-3xl leading-relaxed text-muted-foreground">
                      {says} One on two, three or four evaluations compares them and says which did
                      best.
                    </p>
                  </div>
                  <Button variant="outline" asChild>
                    <Link to={to.write()}>Make the first one</Link>
                  </Button>
                </div>
              }
            >
              <ul className="divide-y">
                {rows.map((report) => (
                  <Saved key={report.id} evaluator={evaluator} report={report} />
                ))}
              </ul>
            </Paged>
          </Section>
        )}
      </Loaded>
    </Page>
  );
}

const By = ({ report: { createdAt, createdBy } }: { report: Json<ReportRef> }) => (
  <>
    <Ago at={createdAt} />
    {createdBy && ` by ${createdBy}`}
  </>
);

/** What it is about and what it says, so that nobody has to open it for that. */
function Saved({
  evaluator: { made, to },
  report,
}: {
  evaluator: Evaluator;
  report: Json<SavedReport<unknown>>;
}) {
  const { document, subjects } = made(report.content);
  return (
    <li className="relative grid gap-3 px-4 py-3 hover:bg-foreground/[0.03]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5">
        <div className="grid min-w-0 gap-0.5">
          <h3 className="text-sm font-medium [overflow-wrap:anywhere]">
            <Link to={to.report(report.id)} className={ROW_LINK}>
              {report.name || document.title}
            </Link>
          </h3>
          <p className="text-muted-foreground">
            {report.name && `${document.title}. `}
            {subjects.length === 1
              ? "On one evaluation"
              : `Compares ${count(subjects.length, "evaluation")}`}
          </p>
        </div>
        <p className="text-muted-foreground">
          Saved <By report={report} />
        </p>
      </div>
      <dl className="grid gap-x-6 gap-y-2 md:grid-cols-3">
        {document.decisions.map(({ question, answer, tone }) => (
          <div key={question} className="grid content-start gap-0.5">
            <dt className="text-muted-foreground">{question}</dt>
            <dd className={cn("font-medium [overflow-wrap:anywhere]", tone && TONES[tone])}>
              <Prose>{answer}</Prose>
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

/** Shows what a report on some evaluations would say now, and saves it. */
export function NewReportPage({ evaluator }: { evaluator: Evaluator }) {
  const { api, of, to, made, choose, unit, says, actions } = evaluator;
  const { get, set } = useFilters();
  const query = useApi<Preview>(`${api}/preview`, { of: get("of") }, { every: EVERY });
  const show = (ids: string[]) => set({ of: ids.join(",") });
  return (
    <Page title="New report" tab={`New report ${of}`}>
      <Loaded query={query} single>
        {({ evaluations, chosen, content, running, saved }) => {
          if (!chosen.length) return <None says={says} begin={to.begin} />;
          const report = content ? made(content) : null;
          const free = evaluations.filter(({ id }) => !chosen.includes(id));
          const common = ({ shared }: { shared: number }) =>
            shared ? `${count(shared, unit)} in common` : "nothing in common";
          return (
            <>
              <FilterRow>
                {chosen.map((id, at) => (
                  <span key={id} className="flex max-w-full items-center gap-1">
                    {choose({
                      label: at ? "and" : "Report on",
                      value: id,
                      options: evaluations.filter(
                        (one) => one.id === id || !chosen.includes(one.id),
                      ),
                      onChange: (other) => show(chosen.with(at, other)),
                    })}
                    {chosen.length > 1 && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Leave out the ${["first", "second", "third", "fourth"][at]} evaluation`}
                        title="Leave it out"
                        onClick={() => show(chosen.filter((one) => one !== id))}
                      >
                        <XIcon />
                      </Button>
                    )}
                  </span>
                ))}
                {chosen.length < MOST &&
                  free.length > 0 &&
                  choose({
                    label: "Compare with",
                    value: null,
                    options: free,
                    about: common,
                    onChange: (id) => show([...chosen, id]),
                  })}
              </FilterRow>
              {saved[0] && <Before saved={saved[0]} to={to} />}
              {report ? (
                <>
                  <Actions>
                    {actions?.(content)}
                    <SaveButton
                      key={chosen.join()}
                      evaluator={evaluator}
                      chosen={chosen}
                      title={report.document.title}
                      running={running}
                    />
                  </Actions>
                  {running && (
                    <Panel className="border-l-2 border-info p-4 max-md:[border-inline:0]">
                      <p>
                        {chosen.length > 1 ? "One of these evaluations is" : "This evaluation is"}{" "}
                        still running, so these numbers can change. The report can be saved when it
                        is over.
                      </p>
                    </Panel>
                  )}
                  <Document document={report.document} />
                </>
              ) : (
                <Panel className="p-4 md:p-6">
                  <p className="text-muted-foreground">
                    {chosen.length > 1
                      ? "One of these evaluations has no result yet, so there is nothing to compare."
                      : "This evaluation has no result yet."}
                  </p>
                </Panel>
              )}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const None = ({ says, begin }: { says: string; begin: string }) => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is nothing to report on yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        {says} So it takes an evaluation first.
      </p>
    </div>
    <Button asChild>
      <Link to={begin}>Start an evaluation</Link>
    </Button>
  </Panel>
);

/** Another one is only worth it when something is new, such as grades that somebody corrected. */
const Before = ({ saved, to }: { saved: Json<ReportRef>; to: Evaluator["to"] }) => (
  <p className="text-muted-foreground">
    There already is{" "}
    <Link to={to.report(saved.id)} className={TEXT_LINK}>
      a saved report
    </Link>{" "}
    on exactly this, from <By report={saved} />. Save another one if something is new, such as
    grades that somebody corrected.
  </p>
);

function SaveButton({
  evaluator: { api, to },
  chosen,
  title,
  running,
}: {
  evaluator: Evaluator;
  chosen: string[];
  /** What it is called without a name. */
  title: string;
  running: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState("");
  const input = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const save = useMutation({
    mutationFn: () =>
      post<{ id: string }>(`${api}/reports`, { evaluations: chosen, name: name.trim() }),
    onSuccess: ({ id }) => void navigate(to.report(id)),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => String(path).startsWith(api),
      }),
  });
  return (
    <>
      <Button
        disabled={running}
        title={running ? "It can be saved when the evaluation is over" : undefined}
        onClick={() => {
          save.reset();
          setAsking(true);
        }}
      >
        <SaveIcon />
        Save the report
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <DialogHeader>
              <DialogTitle>Save this report?</DialogTitle>
              <DialogDescription>
                It stays on the Reports page with the numbers of now. Nobody can change or delete it
                afterwards.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <label htmlFor={input} className="font-medium">
                Name
              </label>
              <Input
                id={input}
                value={name}
                maxLength={120}
                autoComplete="off"
                placeholder={title}
                onChange={(event) => setName(event.target.value)}
              />
              <p className="text-muted-foreground">
                Such as what it was made for. Leave it empty to call it after what it is about.
              </p>
            </div>
            <Refusal error={save.error} />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A saved one, as it was then. */
export function ReportPage({ evaluator }: { evaluator: Evaluator }) {
  const { api, of, to, made } = evaluator;
  const { id = "" } = useParams();
  const query = useApi<SavedReport<unknown>>(`${api}/reports/${id}`, {}, { keep: false });
  const report = query.data;
  return (
    <Page
      title={report ? `Report of ${dayOf(report.createdAt)}` : "Report"}
      tab={report?.name || `Report ${of}`}
    >
      <Loaded query={query} single>
        {(report) => {
          const { document, file, subjects } = kept(made(report.content), report);
          const { gone } = report;
          return (
            <>
              <Actions>
                {!gone.length && subjects.length < MOST && (
                  <Button variant="outline" asChild>
                    <Link to={to.write(...report.evaluations)}>
                      <ColumnsIcon />
                      Compare with others
                    </Link>
                  </Button>
                )}
                <Exports document={document} name={file} />
              </Actions>
              <p className="max-w-3xl leading-relaxed text-muted-foreground print:hidden">
                Saved <By report={report} />, on{" "}
                {subjects.map(({ id, name }, at) => (
                  <span key={id}>
                    {at > 0 && (at === subjects.length - 1 ? " and " : ", ")}
                    {gone.includes(id) ? (
                      `${name} (deleted since)`
                    ) : (
                      <Link to={to.evaluation(id)} className={TEXT_LINK}>
                        {name}
                      </Link>
                    )}
                  </span>
                ))}
                . Its numbers stay as they were then.
              </p>
              <Document document={document} />
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}
