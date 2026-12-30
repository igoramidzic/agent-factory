import { CopyPlusIcon, PlayIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { Fragment, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { CheckRunDetail, CheckSetup } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { LINK } from "@/components/code";
import { Loaded } from "@/components/loaded";
import { Page, PageHeader, Panel, Section } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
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
import { LIVE_MS, post, useApi, type Json } from "@/lib/api";
import { CELL_WORDS, checksTitle, outcomeOf, runWord, tallyOf } from "@/lib/checks";
import { count, formatDuration, formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { ABOVE, BrokenRunner, useChange } from "./frame";
import { ToolList } from "./tool-list";
import { TryLinks } from "./try-links";

type Detail = Json<CheckRunDetail>;

export function CheckRunPage() {
  const { id = "" } = useParams();
  const query = useApi<CheckRunDetail>(
    `/checks/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : 6 * LIVE_MS), keep: false },
  );
  return (
    <Page title={query.data ? checksTitle(query.data) : "Test chats"}>
      <Loaded query={query} above={ABOVE}>
        {(run) => <Run run={run} />}
      </Loaded>
    </Page>
  );
}

function Run({ run }: { run: Detail }) {
  const { name, createdAt, startedBy, revision, used, seconds, state, rows, tools, models } = run;
  const { tries, everyTry } = run;
  const outcome = outcomeOf(run);
  const unnamed = checksTitle({ ...run, name: "" });
  const troubled = rows.flatMap(({ id, title, cells }) =>
    cells
      .filter(({ state }) => state === "broken" || state === "unsteady" || state === "unknown")
      .map((cell) => ({ ...cell, id, title })),
  );
  return (
    <>
      <PageHeader
        above={ABOVE}
        title={checksTitle(run)}
        description={
          <>
            {name && `${unnamed}. `}
            Started <Ago at={createdAt} />
            {startedBy && ` by ${startedBy}`}
            {revision && (
              <>
                {" "}
                on commit <span className="font-mono text-[0.8125rem]">{revision}</span>
              </>
            )}
            .{everyTry && ` It holds each test chat ${tries} times.`}
            {seconds > 0 &&
              ` It used ${formatShort(used)} tokens, and the chats took ${formatDuration(1000 * seconds)} together.`}
          </>
        }
        actions={<Actions run={run} />}
      />
      <BrokenRunner />
      <Panel className="grid gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <State word={{ ...runWord(run), text: undefined }} />
          {state !== "finished" && <Left run={run} />}
        </div>
        {outcome && <p className="max-w-3xl text-sm">{outcome}</p>}
        {state === "stopped" && (
          <p className="max-w-3xl text-muted-foreground">{runWord(run).text}</p>
        )}
        <Continue run={run} />
      </Panel>
      {troubled.length > 0 && (
        <Section title="What needs a look">
          <Panel>
            <ul className="divide-y">
              {troubled.map(({ id, title, model, state, newly, problem, tries }) => (
                <li key={`${id} ${model}`} className="grid gap-1 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <State word={CELL_WORDS[state]} />
                    {newly && <span className="font-medium">Worked in the run before</span>}
                    {models.length > 1 && <Model model={model} />}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <h3 className="font-medium [overflow-wrap:anywhere]">{title}</h3>
                    <TryLinks title={title} tries={tries} />
                  </div>
                  {problem && (
                    <p className="line-clamp-4 max-w-3xl whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
                      {problem}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      <ToolList tools={tools} />
      <AllTests rows={rows} models={models} />
    </>
  );
}

function Left({ run: { models } }: { run: Detail }) {
  const tally = tallyOf(models);
  const all = Object.values(tally).reduce((sum, value) => sum + value, 0);
  return (
    <span className="text-muted-foreground tabular-nums">
      {formatNumber(all - tally.open)} of {count(all, "test chat")}
    </span>
  );
}

function AllTests({ rows, models }: Pick<Detail, "rows" | "models">) {
  const { data: setup } = useApi<CheckSetup>("/checks/setup");
  const nameOf = (area: string) => setup?.areas.find(({ id }) => id === area)?.name ?? area;
  return (
    <Section
      title="Every test chat"
      description="Each mark is one try, and leads to what was said and done in it."
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column>Test chat</Column>
              {models.map(({ model }) => (
                <Column key={model} className="max-w-48 whitespace-normal">
                  <Model model={model} />
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {rows.map(({ id, title, area, cells }, index) => (
              <Fragment key={id}>
                {area !== rows[index - 1]?.area && (
                  <Row className="bg-muted/50 hover:bg-muted/50">
                    <th
                      scope="rowgroup"
                      colSpan={models.length + 1}
                      className="px-4 py-2 font-normal text-muted-foreground"
                    >
                      {nameOf(area)}
                    </th>
                  </Row>
                )}
                <Row>
                  <Cell className="min-w-44 [overflow-wrap:anywhere]">{title}</Cell>
                  {models.map(({ model }) => (
                    <Cell key={model}>
                      <TryLinks
                        title={title}
                        tries={cells.find((cell) => cell.model === model)?.tries ?? []}
                      />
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

function Actions({ run: { id, state, stopped } }: { run: Detail }) {
  const stop = useChange(() => post(`/checks/${id}/stop`));
  return (
    <>
      {state === "running" ? (
        <>
          <Refusal error={stop.error} />
          <Button
            variant="outline"
            disabled={stop.isPending || !!stopped}
            onClick={() => stop.mutate()}
          >
            <SquareIcon />
            {stopped ? "Stopping…" : "Stop"}
          </Button>
        </>
      ) : (
        <Button variant="outline" asChild>
          <Link to={to.newChecks({ like: id })} className={LINK}>
            <CopyPlusIcon />
            Start one like it
          </Link>
        </Button>
      )}
      <Delete id={id} />
    </>
  );
}

/** Holds what is left, and once more what came to nothing. */
function Continue({ run: { id, state, models } }: { run: Detail }) {
  const go = useChange(() => post(`/checks/${id}/continue`));
  const { unknown } = tallyOf(models);
  if (state === "running" || (state === "finished" && !unknown)) return null;
  return (
    <div className="grid justify-items-start gap-2">
      <Button disabled={go.isPending} onClick={() => go.mutate()}>
        <PlayIcon />
        {state === "finished" ? "Hold the missing ones again" : "Go on"}
      </Button>
      <Refusal error={go.error} />
    </div>
  );
}

function Delete({ id }: { id: string }) {
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const remove = useChange(
    () => post(`/checks/${id}/delete`),
    () => void navigate(to.checks()),
  );
  return (
    <>
      <Button
        variant="outline"
        size="icon"
        aria-label="Delete this run"
        title="Delete this run"
        onClick={() => {
          remove.reset();
          setAsking(true);
        }}
      >
        <Trash2Icon />
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this run?</DialogTitle>
            <DialogDescription>Its results and conversations are gone for good.</DialogDescription>
          </DialogHeader>
          <Refusal error={remove.error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? "Deleting…" : "Delete it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
