import { DownloadIcon, FileTextIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { EvaluationRef, Report, ReportAnswer } from "@af/admin-api";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Panel } from "@/components/page";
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
    <>
      <Loaded query={query}>
        {({ evaluations, report }) =>
          report ? (
            nameOf && (
              <>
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
                  <span className="flex flex-wrap gap-2 sm:ml-auto">
                    <TargetsButton targets={report.targets} />
                    <Exports report={report} nameOf={nameOf} />
                  </span>
                </FilterRow>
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
    </>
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

/** On paper, what matters is on the first page, and the details begin on the second. */
function Document({ document }: { document: ReportDocument }) {
  const { title, about, decisions, summary, details } = document;
  return (
    <article
      aria-label={title}
      className="grid grid-cols-[minmax(0,1fr)] gap-8 sm:[&_code]:whitespace-nowrap print:block"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        <header className="grid gap-1.5">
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
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 border-t-2 border-foreground pt-6 print:break-before-page print:border-t-0 print:pt-0">
        <h2 className="text-lg font-semibold tracking-tight">Details</h2>
        {details.map((section) => (
          <Chapter key={section.title} section={section} />
        ))}
      </div>
    </article>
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
      <p className="leading-relaxed">
        <Prose>{text.join(" ")}</Prose>
      </p>
    </section>
  );
}

const Chapter = ({ section: { title, parts, link } }: { section: ReportSection }) => (
  <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
    <h3 className="text-sm font-medium break-after-avoid">{title}</h3>
    {parts.map((part, index) => (
      <Part key={index} part={part} />
    ))}
    {link && (
      <Button variant="outline" className="justify-self-start print:hidden" asChild>
        <Link to={link.to}>{link.label}</Link>
      </Button>
    )}
  </section>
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

const Said = ({ cell }: { cell: ReportCell }) =>
  typeof cell === "string" ? (
    <Prose>{cell}</Prose>
  ) : (
    <span className={cn("font-medium", TONES[cell.tone])}>{cell.text}</span>
  );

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
              <Column key={index} className={cn("print:whitespace-normal", number && NUMBER)}>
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
                    "print:[&_code]:whitespace-normal",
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
