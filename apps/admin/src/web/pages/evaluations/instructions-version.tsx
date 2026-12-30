import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useParams } from "react-router";
import type { Instruction, InstructionLine, InstructionsDetail } from "@af/admin-api";
import { VersionId } from "@/components/evaluation-bits";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { formatNumber, formatTime } from "@/lib/format";
import { useVersionNames, type NameOf } from "@/lib/instructions";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { INSTRUCTION_KINDS, TOLD } from "@/lib/words";
import { Tried } from "./instructions";

type Detail = Json<InstructionsDetail>;
type Against = NonNullable<Detail["against"]>;

const ABOVE = { label: "Instructions", to: to.instructions() };

/** One version of what a model is told: all of it, and how it differs from any other. */
export function InstructionsVersionPage() {
  const { version = "" } = useParams();
  const { get, set } = useFilters();
  const nameOf = useVersionNames();
  const query = useApi<InstructionsDetail>(`/evaluations/instructions/${version}`, {
    against: get("against"),
  });
  return (
    <Page title={nameOf ? `Instructions of ${nameOf(version)}` : "Instructions"}>
      <Loaded query={query} above={ABOVE}>
        {(detail) =>
          nameOf && (
            <Version
              key={detail.version}
              detail={detail}
              nameOf={nameOf}
              onCompare={(against) => set({ against })}
            />
          )
        }
      </Loaded>
    </Page>
  );
}

function Version({
  detail,
  nameOf,
  onCompare,
}: {
  detail: Detail;
  nameOf: NameOf;
  onCompare: (version: string) => void;
}) {
  const { version, since, inUse, lost, parts, against, others } = detail;
  const { label } = TOLD[detail.for];
  return (
    <>
      <PageHeader
        above={{
          ...ABOVE,
          to: to.instructions({ for: detail.for === "judge" ? "judge" : undefined }),
        }}
        title={`${label}, ${nameOf(version)}`}
        description={
          <>
            {inUse && "In use now. "}First used <time dateTime={since}>{formatTime(since)}</time>.
            Its ID is <VersionId>{version}</VersionId>.
          </>
        }
      />
      <Section title="Evaluations with it">
        <Panel className="p-4">
          <Tried version={detail} all />
        </Panel>
      </Section>
      {lost ? (
        <Panel>
          <Nothing>
            Only the ID of this version is known. It is from before auto review kept the text.
          </Nothing>
        </Panel>
      ) : (
        <>
          <Section
            title="What is different"
            actions={
              others.length > 0 && (
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">Compared with</span>
                  <Select value={against?.version ?? ""} onValueChange={onCompare}>
                    <SelectTrigger aria-label="Compared with" className="bg-card">
                      <SelectValue placeholder="Choose a version" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      {others.map((other) => (
                        <SelectItem key={other.version} value={other.version}>
                          {nameOf(other.version)}
                          <VersionId>{other.version}</VersionId>
                          {other.inUse && <span className="text-muted-foreground">in use</span>}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )
            }
          >
            <Differences against={against} others={others.length} />
          </Section>
          <Section
            title="All of it"
            description={`Word for word what the ${label.toLowerCase()} gets, besides the pull request itself.`}
          >
            <Panel>
              <ul className="divide-y">
                {parts.map((part) => (
                  <li key={`${part.kind} ${part.name}`}>
                    <Fold title={<PartName part={part} />}>
                      <pre className="border-t bg-muted/30 p-4 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {part.text}
                      </pre>
                    </Fold>
                  </li>
                ))}
              </ul>
            </Panel>
          </Section>
        </>
      )}
    </>
  );
}

const PartName = ({ part: { kind, name } }: { part: Pick<Instruction, "kind" | "name"> }) => (
  <>
    <span className="text-muted-foreground">{INSTRUCTION_KINDS[kind]}</span>
    {kind !== "limit" && (
      <span className={cn("font-medium", kind === "tool" && "font-mono text-[0.8125rem]")}>
        {" "}
        {name}
      </span>
    )}
  </>
);

function Differences({ against, others }: { against: Against | null; others: number }) {
  if (!against)
    return (
      <Panel>
        <Nothing>
          {others
            ? "No version before it was kept. Choose another one to compare it with."
            : "There is no other version whose text was kept."}
        </Nothing>
      </Panel>
    );
  if (!against.changes.length)
    return (
      <Panel>
        <Nothing>Nothing. Both say the same.</Nothing>
      </Panel>
    );
  const said = { added: "new", removed: "gone", changed: "" };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {against.changes.map((change) => (
        <Panel key={`${change.kind} ${change.name}`}>
          <Fold
            open
            title={<PartName part={change} />}
            aside={
              <>
                {said[change.change] && `${said[change.change]}, `}
                {change.lines.added > 0 && `+${formatNumber(change.lines.added)}`}{" "}
                {change.lines.removed > 0 && `−${formatNumber(change.lines.removed)}`}
              </>
            }
          >
            <div className="border-t font-mono text-[0.8125rem] leading-relaxed">
              {change.diff.map((line, index) => (
                <Line key={index} line={line} />
              ))}
            </div>
          </Fold>
        </Panel>
      ))}
    </div>
  );
}

/** Its lines are sentences and not code, so that long ones go on below. */
function Line({ line: { old, new: now, text, marks } }: { line: Json<InstructionLine> }) {
  const [gone, added] = [!!old && !now, !!now && !old];
  // Between two parts of the same text. Where that is in the text says nothing here.
  if (!old && !now)
    return <div className="border-y bg-muted/60 px-4 text-muted-foreground first:hidden">…</div>;
  return (
    <div
      className={cn("flex gap-3 px-4 py-0.5", added && "bg-positive/10", gone && "bg-negative/10")}
    >
      <span className="w-2 shrink-0 text-muted-foreground select-none">
        {added ? "+" : gone ? "−" : ""}
      </span>
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {(added || gone) && <span className="sr-only">{added ? "New: " : "Gone: "}</span>}
        <Marked text={text} marks={marks} tone={added ? "bg-positive/25" : "bg-negative/25"} />
      </span>
    </div>
  );
}

function Marked({
  text,
  marks,
  tone,
}: {
  text: string;
  marks: Json<InstructionLine>["marks"];
  tone: string;
}): ReactNode {
  // The first character says only whether the line is new.
  const places = marks as unknown as [number, number][];
  return (
    <>
      {places.map(([from, to], index) => (
        <span key={from}>
          {text.slice(places[index - 1]?.[1] ?? 1, from)}
          <mark className={cn("text-inherit", tone)}>{text.slice(from, to)}</mark>
        </span>
      ))}
      {text.slice(places.at(-1)?.[1] ?? 1)}
    </>
  );
}

function Fold({
  title,
  aside,
  open: start = false,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(start);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-start gap-2 px-4 py-2.5 text-left outline-none hover:bg-foreground/[0.03] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn("mt-0.5 size-4 shrink-0 transition-transform", open && "rotate-90")}
        />
        <span className="min-w-0 flex-1">{title}</span>
        {aside && <span className="shrink-0 text-muted-foreground tabular-nums">{aside}</span>}
      </button>
      {open && children}
    </>
  );
}
