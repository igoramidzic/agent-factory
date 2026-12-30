import { ChevronRightIcon, DownloadIcon, FileTextIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { EvaluationRef, Report, ReportAnswer } from "@af/admin-api";
import { TEXT_LINK } from "@/components/code";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Page, Panel, Actions } from "@/components/page";
import { Prose } from "@/components/prose";
import { TONES } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useApi, type Json } from "@/lib/api";
import { grouped, titleOf } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { formatDate } from "@/lib/format";
import { useVersionNames, type NameOf } from "@/lib/instructions";
import { to } from "@/lib/links";
import { documentOf, fileNameOf, markdownOf, versionOf } from "@/lib/report";
import type {
  Decision,
  ReportCell,
  ReportDocument,
  ReportPart,
  ReportSection,
  ReportTable,
} from "@/lib/report";
import { cn } from "@/lib/utils";
import { TargetsButton } from "./targets";

type Reference = Json<EvaluationRef>;
/** For an evaluation that is compared with no other. */
const NONE = "none";

/** What an evaluation says to whoever decides, on a page that can be printed and sent on. */
export function ReportPage() {
  const { get, set } = useFilters();
  const [of, against] = [get("of"), get("with")];
  const nameOf = useVersionNames();
  const query = useApi<ReportAnswer>(
    "/evaluations/report",
    { of, with: against },
    { every: 30_000 },
  );
  return (
    <Page title="Report">
      <Loaded query={query}>
        {({ evaluations, report }) =>
          report ? (
            nameOf && (
              <>
                <div className="grid gap-6 print:hidden">
                  <Actions>
                    <TargetsButton targets={report.targets} />
                    <Exports report={report} nameOf={nameOf} />
                  </Actions>
                  <FilterRow>
                    <Evaluations
                      label="Report on"
                      value={report.next.id}
                      options={evaluations}
                      nameOf={nameOf}
                      onChange={(of) => set({ of, with: undefined })}
                    />
                    <Evaluations
                      label="Compared with"
                      value={report.current?.id ?? NONE}
                      options={evaluations.filter(({ id }) => id !== report.next.id)}
                      nameOf={nameOf}
                      none="No other version"
                      onChange={(id) => set({ of: report.next.id, with: id })}
                    />
                  </FilterRow>
                </div>
                <Document document={documentOf(report, nameOf)} />
              </>
            )
          ) : (
            <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
              <div className="grid gap-1">
                <h2 className="text-sm font-medium">There is nothing to report on yet</h2>
                <p className="max-w-3xl leading-relaxed text-muted-foreground">
                  After an evaluation, its report says whether a version of auto review can be
                  released, and which model it should use.
                </p>
              </div>
              <Button asChild>
                <Link to={to.newEvaluation()}>Start an evaluation</Link>
              </Button>
            </Panel>
          )
        }
      </Loaded>
    </Page>
  );
}

/** Chooses an evaluation, under the version of the instructions that it tried. */
function Evaluations({
  label,
  value,
  options,
  nameOf,
  none,
  onChange,
}: {
  label: string;
  value: string;
  options: Reference[];
  nameOf: NameOf;
  /** What it says for none of them, if that can be chosen. */
  none?: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="flex max-w-full items-center gap-2">
      <span className="whitespace-nowrap text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="max-w-72 min-w-0 bg-card">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start" className="max-w-[calc(100vw-2rem)]">
          {none && <SelectItem value={NONE}>{none}</SelectItem>}
          {[...grouped(options, (one) => versionOf(one, nameOf))].map(([version, evaluations]) => (
            <SelectGroup key={version}>
              <SelectLabel className="first-letter:uppercase">{version}</SelectLabel>
              {evaluations.map((one) => (
                <SelectItem key={one.id} value={one.id}>
                  <span className="truncate">{titleOf(one)}</span>
                  <span className="whitespace-nowrap text-muted-foreground">
                    {formatDate(one.createdAt)}
                    {!one.finished && ", not finished"}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

function Exports({ report, nameOf }: { report: Json<Report>; nameOf: NameOf }) {
  /** The browser calls the file that it prints to after the page. */
  const print = () => {
    const { title } = document;
    document.title = fileNameOf(report, nameOf);
    window.addEventListener("afterprint", () => void (document.title = title), { once: true });
    window.print();
  };
  const download = () => {
    const file = new Blob([markdownOf(documentOf(report, nameOf))], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = `${fileNameOf(report, nameOf)}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <>
      <Button variant="outline" onClick={download}>
        <DownloadIcon />
        Markdown
      </Button>
      <Button onClick={print}>
        <FileTextIcon />
        Save as PDF
      </Button>
    </>
  );
}

/**
 * The answers and what they rest on, and below them the rest, closed until somebody asks for it.
 * On paper all of it is open, and begins on the second page.
 */
function Document({ document }: { document: ReportDocument }) {
  const { title, about, decisions, summary, details } = document;
  const [open, setOpen] = useState(new Set<string>());
  const all = details.flatMap(({ sections }) => sections.map(({ title }) => title));
  const whole = all.every((title) => open.has(title));
  return (
    <article
      aria-label={title}
      className="grid grid-cols-[minmax(0,1fr)] gap-8 sm:[&_code]:whitespace-nowrap print:block"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        <header className="grid gap-1">
          <h2 className="text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h2>
          <p className="max-w-3xl leading-relaxed text-muted-foreground">{about}</p>
        </header>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 print:grid-cols-2">
          {decisions.map((decision) => (
            <Answer key={decision.question} decision={decision} />
          ))}
        </div>
        {summary.map((section) => (
          <Chapter key={section.title} section={section} />
        ))}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 print:break-before-page">
        {details.map(({ title, sections }, index) => (
          <section key={title} className="grid grid-cols-[minmax(0,1fr)] gap-3">
            <div className="flex items-end justify-between gap-4">
              <h2 className="text-sm font-medium break-after-avoid print:text-lg print:font-semibold">
                {title}
              </h2>
              {!index && (
                <button
                  type="button"
                  onClick={() => setOpen(new Set(whole ? [] : all))}
                  className={cn(TEXT_LINK, "cursor-pointer print:hidden")}
                >
                  {whole ? "Close all" : "Open all"}
                </button>
              )}
            </div>
            <Panel className="divide-y print:mx-0 print:grid print:gap-8 print:divide-y-0 print:border-0 print:bg-transparent print:ring-0">
              {sections.map((section) => (
                <Detail
                  key={section.title}
                  section={section}
                  open={open.has(section.title)}
                  onToggle={() =>
                    setOpen((before) => {
                      const after = new Set(before);
                      if (!after.delete(section.title)) after.add(section.title);
                      return after;
                    })
                  }
                />
              ))}
            </Panel>
          </section>
        ))}
      </div>
    </article>
  );
}

function Detail({
  section: { title, brief, parts, link },
  open,
  onToggle,
}: {
  section: ReportSection;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  return (
    <section>
      <h3 className="font-medium break-after-avoid print:mb-3 print:text-sm">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left outline-none hover:bg-foreground/[0.03] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset print:p-0"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform print:hidden",
              open && "rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-6">
            <span>{title}</span>
            {brief && (
              <span className="font-normal text-muted-foreground print:hidden">{brief}</span>
            )}
          </span>
        </button>
      </h3>
      <div
        id={id}
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] gap-3 px-4 pt-1 pb-5 md:pl-11 print:grid print:p-0",
          !open && "hidden",
        )}
      >
        <Parts parts={parts} link={link} />
      </div>
    </section>
  );
}

function Answer({ decision: { question, answer, tone, text } }: { decision: Decision }) {
  return (
    <section className="grid content-start gap-2 border-2 border-foreground bg-card p-4 print:break-inside-avoid">
      <h3 className="text-muted-foreground">{question}</h3>
      <p
        className={cn(
          "text-lg font-semibold tracking-tight [overflow-wrap:anywhere]",
          tone && TONES[tone],
        )}
      >
        <Prose>{answer}</Prose>
      </p>
      <ul className="grid gap-1 leading-relaxed">
        {text.map((line) => (
          <li key={line}>
            <Prose>{line}</Prose>
          </li>
        ))}
      </ul>
    </section>
  );
}

const Chapter = ({ section: { title, parts, link } }: { section: ReportSection }) => (
  <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
    <h3 className="text-sm font-medium break-after-avoid">{title}</h3>
    <Parts parts={parts} link={link} />
  </section>
);

const Parts = ({ parts, link }: Pick<ReportSection, "parts" | "link">) => (
  <>
    {parts.map((part, index) => (
      <Part key={index} part={part} />
    ))}
    {link && (
      <Button variant="outline" className="justify-self-start print:hidden" asChild>
        <Link to={link.to}>{link.label}</Link>
      </Button>
    )}
  </>
);

function Part({ part }: { part: ReportPart }): ReactNode {
  if ("table" in part) return <Numbers table={part.table} />;
  if ("list" in part)
    return (
      <ul className="grid max-w-3xl list-disc gap-1.5 pl-5 leading-relaxed">
        {part.list.map((line) => (
          <li key={line} className="[overflow-wrap:anywhere] print:break-inside-avoid">
            <Prose>{line}</Prose>
          </li>
        ))}
      </ul>
    );
  return (
    <p className="max-w-3xl leading-relaxed [overflow-wrap:anywhere]">
      <Prose>{part.text}</Prose>
    </p>
  );
}

function Said({ cell }: { cell: ReportCell }) {
  if (typeof cell === "string") return <Prose>{cell}</Prose>;
  const { text, tone, share } = cell;
  return (
    <>
      <span className={cn(tone && ["font-medium", TONES[tone]])}>{text}</span>
      {share !== undefined && (
        <span
          aria-hidden="true"
          className="mt-1 ml-auto block h-1 w-full max-w-28 bg-foreground/10"
        >
          <span className="block h-full bg-chart-1" style={{ width: `${share * 100}%` }} />
        </span>
      )}
    </>
  );
}

/** On paper, a table with no more rows than this is not split over two pages. */
const SHORT = 8;

function Numbers({ table: { columns, rows } }: { table: ReportTable }) {
  return (
    <Panel
      className={cn(
        "print:mx-0 print:ring-0 print:[border-block:1px_solid_var(--border)]",
        rows.length <= SHORT && "print:break-inside-avoid",
      )}
    >
      <Table>
        <Head>
          <Row>
            {columns.map(({ label, number }, index) => (
              <Column key={index} className={cn("whitespace-normal", number && NUMBER)}>
                {label}
              </Column>
            ))}
          </Row>
        </Head>
        <Body>
          {rows.map((cells, row) => (
            <Row key={row} className="print:break-inside-avoid">
              {cells.map((cell, index) => (
                <Cell
                  key={index}
                  className={cn(
                    "wrap-break-word",
                    // Where there is little room, names go on below, and numbers do not.
                    // Most names of models have room in one line.
                    "has-[code]:min-w-44 print:[&_code]:whitespace-normal",
                    columns[index]!.number && cn(NUMBER, "whitespace-nowrap"),
                  )}
                >
                  <Said cell={cell} />
                </Cell>
              ))}
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}
