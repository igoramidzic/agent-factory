import { PlusIcon } from "lucide-react";
import { Link } from "react-router";
import type { CheckRunRow, Listed } from "@af/admin-api";
import { ROW_LINK } from "@/components/code";
import { Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Page, PageHeader } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi } from "@/lib/api";
import { checksTitle, partsOf, runWord } from "@/lib/checks";
import { shortName } from "@/lib/experiments";
import { useFilters } from "@/lib/filters";
import { formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { BrokenRunner } from "./frame";

/** Runs on one page, as many as the server hands out. */
const LIST = 20;

export function ChecksPage() {
  const filters = useFilters();
  const query = useApi<Listed<CheckRunRow>>(
    "/checks",
    { skip: (filters.page - 1) * LIST },
    {
      every: (last) =>
        last?.rows.some(({ state }) => state === "running") ? LIVE_MS : 6 * LIVE_MS,
    },
  );
  return (
    <Page title="Test chats">
      <PageHeader
        title="Test chats"
        description="Holds chats with the real chat service and checks what came of them: that the tools, GitLab, Jira, the codebase index, pushing and permissions still work."
        actions={
          <Button asChild>
            <Link to={to.newChecks()}>
              <PlusIcon />
              New run
            </Link>
          </Button>
        }
      />
      <BrokenRunner />
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged filters={filters} total={total} size={LIST} shown={rows.length} none={<First />}>
            <Table>
              <Head>
                <Row>
                  <Column>Run</Column>
                  <Column>Result</Column>
                  <Column className="max-lg:hidden">Commit</Column>
                  <Column className={cn(NUMBER, "max-lg:hidden")}>Tokens</Column>
                  <Column className="max-sm:hidden">Started</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => (
                  <Row key={row.id}>
                    <Cell className="min-w-44">
                      <Link
                        to={to.checkRun(row.id)}
                        data-row
                        className={cn("font-medium [overflow-wrap:anywhere]", ROW_LINK)}
                      >
                        {checksTitle(row)}
                      </Link>
                    </Cell>
                    <Cell>
                      <State word={runWord(row)} />
                      <ul className="text-muted-foreground tabular-nums">
                        {row.models.map(({ model, tally }) => (
                          <li key={model} className="[overflow-wrap:anywhere]">
                            {row.models.length > 1 && `${shortName(model)}: `}
                            {partsOf(tally)}
                          </li>
                        ))}
                      </ul>
                    </Cell>
                    <Cell className="font-mono text-[0.8125rem] text-muted-foreground max-lg:hidden">
                      {row.revision ?? "–"}
                    </Cell>
                    <Cell className={cn(NUMBER, "max-lg:hidden")}>{formatShort(row.used)}</Cell>
                    <Cell className="text-muted-foreground max-sm:hidden">
                      <Ago at={row.createdAt} />
                      {row.startedBy && <p>by {row.startedBy}</p>}
                    </Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Paged>
        )}
      </Loaded>
    </Page>
  );
}

/** What this is, while there is none. */
const First = () => (
  <div className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">Nothing was tested yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        Each test chat gets a chat service of its own, with made-up repositories on a GitLab that
        only exists for it. A model answers as in any chat. Then it is checked which tools were
        called and what was changed, pushed or written. Nothing reaches a real GitLab or Jira.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChecks()}>Start the first run</Link>
    </Button>
  </div>
);
