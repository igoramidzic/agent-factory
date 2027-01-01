/** How a report and a comparison look, on a page that can be printed and sent on. */

import { ChevronRightIcon, DownloadIcon, FileTextIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ShareBar } from "@/components/bars";
import { TEXT_LINK } from "@/components/code";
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
import type {
  Decision,
  Figure,
  ReportCell,
  ReportDocument,
  ReportPart,
  ReportSection,
  ReportTable,
} from "@/lib/evaluations/document";
import { markdownOf } from "@/lib/evaluations/markdown";
import { cn } from "@/lib/utils";

/** Chooses what a document is about. */
export function SubjectSelect({
  label,
  value,
  groups,
  onChange,
}: {
  label: string;
  /** Null: none is chosen yet. */
  value: string | null;
  groups: {
    label: string;
    /** What is chosen only has room for its name. */
    options: { id: string; name: string; about: (string | false | undefined)[] }[];
  }[];
  onChange: (id: string) => void;
}) {
  return (
    <label className="flex max-w-full items-center gap-2">
      <span className="whitespace-nowrap text-muted-foreground">{label}</span>
      <Select value={value ?? ""} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="max-w-80 min-w-0 bg-card">
          <SelectValue placeholder="Choose one" />
        </SelectTrigger>
        <SelectContent position="popper" align="start" className="max-w-[calc(100vw-2rem)]">
          {groups.map(({ label, options }) => (
            <SelectGroup key={label}>
              <SelectLabel className="first-letter:uppercase">{label}</SelectLabel>
              {options.map(({ id, name, about }) => (
                <SelectItem key={id} value={id}>
                  <span className="truncate">{name}</span>
                  <span className="whitespace-nowrap text-muted-foreground in-data-[slot=select-value]:hidden">
                    {about.filter(Boolean).join(", ")}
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

/** Saves a document as a file, or lets the browser print it. */
export function Exports({ document: made, name }: { document: ReportDocument; name: string }) {
  /** The browser calls the file that it prints to after the page. */
  const print = () => {
    const { title } = document;
    document.title = name;
    window.addEventListener("afterprint", () => void (document.title = title), { once: true });
    window.print();
  };
  const download = () => {
    const file = new Blob([markdownOf(made)], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = `${name}.md`;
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
 *
 * On paper, nothing that can go on over several pages may be in a grid: the browser does not make
 * a row of a grid larger when a page ends within it, and prints what follows on top of it.
 * Browsers leave out backgrounds too, unless told otherwise, and the bars are nothing else.
 */
export function Document({ document }: { document: ReportDocument }) {
  const { title, about, decisions, summary, details } = document;
  const [open, setOpen] = useState(new Set<string>());
  const all = details.flatMap(({ sections }) => sections.map(({ title }) => title));
  const whole = all.every((title) => open.has(title));
  return (
    <article
      aria-label={title}
      className="grid grid-cols-[minmax(0,1fr)] gap-8 sm:[&_code]:whitespace-nowrap print:block print:[print-color-adjust:exact]"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 print:block print:space-y-6">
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
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 print:block print:break-before-page print:space-y-10">
        {details.map(({ title, sections }, index) => (
          <section
            key={title}
            className="grid grid-cols-[minmax(0,1fr)] gap-3 print:block print:space-y-4"
          >
            <div className="flex items-end justify-between gap-4 break-after-avoid">
              <h2 className="text-sm font-medium print:text-lg print:font-semibold">{title}</h2>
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
            <Panel className="divide-y print:mx-0 print:space-y-8 print:divide-y-0 print:border-0 print:bg-transparent print:ring-0">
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
              "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform print:hidden",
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
        // It is always there, for paper. So its row grows and shrinks, and not a Collapsible.
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,visibility] duration-200 ease-out motion-reduce:transition-none print:visible print:block print:transition-none",
          open ? "grid-rows-[1fr]" : "invisible grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden print:overflow-visible">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 px-4 pt-1 pb-5 md:pl-11 print:block print:space-y-3 print:p-0">
            <Parts parts={parts} link={link} />
          </div>
        </div>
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
  <section className="grid grid-cols-[minmax(0,1fr)] gap-3 print:block print:space-y-3">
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
  if ("figures" in part) return <Figures figures={part.figures} />;
  if ("table" in part) return <Numbers table={part.table} />;
  if ("list" in part)
    return (
      <ul className="grid max-w-3xl list-disc gap-1.5 pl-5 leading-relaxed print:block print:space-y-1.5">
        {part.list.map((line) => (
          <li key={line} className="[overflow-wrap:anywhere] print:break-inside-avoid">
            <Prose>{line}</Prose>
          </li>
        ))}
      </ul>
    );
  return (
    // What it says is about what follows, such as a table.
    <p className="max-w-3xl leading-relaxed [overflow-wrap:anywhere] not-last:break-after-avoid print:break-inside-avoid">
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

/** Each name is right above its number, so no eye has to cross the page. */
const Figures = ({ figures }: { figures: Figure[] }) => (
  <Panel className="overflow-hidden print:mx-0 print:break-inside-avoid print:ring-0 print:[border:1px_solid_var(--border)]">
    <dl className="grid grid-cols-2 lg:grid-cols-3 print:grid-cols-3">
      {figures.map(({ label, value, hint, share }) => (
        // The lines are around each, so that the last row can have fewer.
        <div
          key={label}
          className="flex flex-col gap-0.5 px-4 py-3 shadow-[0_0_0_0.5px_var(--border)]"
        >
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold tracking-tight tabular-nums">{value}</dd>
          {hint && <dd className="text-muted-foreground">{hint}</dd>}
          {share !== undefined && (
            <dd className="mt-auto pt-2">
              <ShareBar share={share} />
            </dd>
          )}
        </div>
      ))}
    </dl>
  </Panel>
);

/** On paper, a table with no more rows than this is not split over two pages. */
const SHORT = 12;

function Numbers({ table: { columns, rows } }: { table: ReportTable }) {
  return (
    <Panel
      className={cn(
        "print:mx-0 print:ring-0 print:[border-block:1px_solid_var(--border)]",
        // As wide as what is in it. Spread over the page, a name and its numbers would be far apart.
        "md:w-fit md:max-w-full print:w-auto",
        rows.length <= SHORT && "print:break-inside-avoid",
      )}
    >
      <Table>
        <Head>
          <Row className="print:last:border-b">
            {columns.map(({ label, number }, index) => (
              <Column
                key={index}
                className={cn("whitespace-normal md:px-4 print:px-2", number && NUMBER)}
              >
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
                    "wrap-break-word md:px-4 print:px-2",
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
