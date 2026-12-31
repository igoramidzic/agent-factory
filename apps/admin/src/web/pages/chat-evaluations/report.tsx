import { ColumnsIcon } from "lucide-react";
import { Link } from "react-router";
import type { ChatReportAnswer } from "@af/admin-api";
import { Document, Exports } from "@/components/document";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Page, Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/api";
import { chatDocumentOf, chatFileOf } from "@/lib/chat-report";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { ChatSelect } from "./chat-select";

/** What one evaluation says to whoever decides about the chats. */
export function ChatReportPage() {
  const { get, set } = useFilters();
  const of = get("of");
  const query = useApi<ChatReportAnswer>("/chat-evaluations/report", { of }, { every: 30_000 });
  return (
    <Page title="Report" tab="Report on the chats">
      <Loaded query={query}>
        {({ evaluations, report }) => {
          if (!evaluations.length || (!report && !of)) return <None />;
          const document = report && chatDocumentOf(report);
          return (
            <>
              <div className="grid gap-6 print:hidden">
                {document && (
                  <Actions>
                    <Button variant="outline" asChild>
                      <Link to={to.chatComparison({ of: report.evaluation.id })}>
                        <ColumnsIcon />
                        Compare
                      </Link>
                    </Button>
                    <Exports document={document} name={chatFileOf(report.evaluation)} />
                  </Actions>
                )}
                <FilterRow>
                  <ChatSelect
                    label="Report on"
                    value={report?.evaluation.id ?? of ?? null}
                    options={evaluations}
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
        After an evaluation, its report says whether everything in the chats works, how well the
        model handles long ones, and how far the grades can be trusted.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChatEvaluation()}>Start an evaluation</Link>
    </Button>
  </Panel>
);

const Waiting = () => (
  <Panel className="p-4 md:p-6">
    <p className="text-muted-foreground">No test chat of this evaluation is over yet.</p>
  </Panel>
);
