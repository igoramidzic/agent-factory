import { ColumnsIcon } from "lucide-react";
import { Link } from "react-router";
import type { ReportAnswer } from "@af/admin-api";
import { Document, Exports } from "@/components/document";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Page, Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { useVersionNames } from "@/lib/instructions";
import { to } from "@/lib/links";
import { documentOf, fileNameOf } from "@/lib/report";
import { EvaluationSelect } from "./evaluation-select";

/** What one evaluation says to whoever decides. */
export function ReportPage() {
  const { get, set } = useFilters();
  const of = get("of");
  const nameOf = useVersionNames();
  const query = useApi<ReportAnswer>("/evaluations/report", { of }, { every: 30_000 });
  return (
    <Page title="Report">
      <Loaded query={query}>
        {({ evaluations, report }) => {
          if (!evaluations.length || (!report && !of)) return <None />;
          if (!nameOf) return null;
          const document = report && documentOf(report, nameOf);
          return (
            <>
              <div className="grid gap-6 print:hidden">
                {document && (
                  <Actions>
                    <Button variant="outline" asChild>
                      <Link to={to.compare({ of: report.evaluation.id })}>
                        <ColumnsIcon />
                        Compare
                      </Link>
                    </Button>
                    <Exports document={document} name={fileNameOf(report, nameOf)} />
                  </Actions>
                )}
                <FilterRow>
                  <EvaluationSelect
                    label="Report on"
                    value={report?.evaluation.id ?? of ?? null}
                    options={evaluations}
                    nameOf={nameOf}
                    onChange={(of) => set({ of })}
                  />
                </FilterRow>
              </div>
              {document ? <Document document={document} /> : <Waiting />}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const None = () => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There is nothing to report on yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        After an evaluation, its report says how well the model reviews, what it misses, and how far
        the grades can be trusted.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newEvaluation()}>Start an evaluation</Link>
    </Button>
  </Panel>
);

const Waiting = () => (
  <Panel className="p-4 md:p-6">
    <p className="text-muted-foreground">No review of this evaluation has ended yet.</p>
  </Panel>
);
