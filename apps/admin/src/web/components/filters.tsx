import { ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { TEXT_LINK } from "@/components/code";
import { Nothing, Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatNumber } from "@/lib/format";
import { PAGE, type Filters } from "@/lib/filters";
import { TIMES } from "@/lib/periods";
import { cn } from "@/lib/utils";

export const FilterRow = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-2 print:hidden">{children}</div>
);

const TYPING_MS = 250;

/** Narrows a list down as one types. */
export function SearchBox({
  filters,
  name = "q",
  label,
  className,
}: {
  filters: Pick<Filters, "get" | "set">;
  name?: string;
  label: string;
  className?: string;
}) {
  const current = filters.get(name) ?? "";
  const [text, setText] = useState(current);
  const [known, setKnown] = useState(current);
  const [sent, setSent] = useState(current);
  const { set } = filters;
  // The address follows a little later than it is sent, and by then somebody can have typed more.
  // It can also change without typing, such as on the way back.
  if (current !== known) {
    setKnown(current);
    if (current !== sent) {
      setSent(current);
      setText(current);
    }
  }
  useEffect(() => {
    const wanted = text.trim();
    if (wanted === sent) return;
    const timer = setTimeout(() => {
      setSent(wanted);
      set({ [name]: wanted || undefined }, { replace: true });
    }, TYPING_MS);
    return () => clearTimeout(timer);
  }, [text, sent, name, set]);
  return (
    <InputGroup className={cn("w-full bg-card sm:w-72", className)}>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="[&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs" aria-label="Clear" onClick={() => setText("")}>
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

/** An empty value is not allowed in a list, and stands for no filter. */
const ALL = "all";

export interface Option {
  value: string;
  label: ReactNode;
  count?: number;
}

/** Those that have a word each, in the order of the words. */
export const optionsOf = (words: Record<string, { label: string }>): Option[] =>
  Object.entries(words).map(([value, { label }]) => ({ value, label }));

/** One of several, or all of them. */
export function Pick({
  filters,
  name,
  label,
  all,
  options,
}: {
  filters: Pick<Filters, "get" | "set">;
  name: string;
  /** For a screen reader. */
  label: string;
  /** What it says without a choice. Undefined: the first option is what it is by default. */
  all?: string;
  options: Option[];
}) {
  const first = all ? undefined : options[0]?.value;
  const chosen = filters.get(name) ?? first ?? ALL;
  return (
    <Select
      value={chosen}
      onValueChange={(value) =>
        filters.set({ [name]: value === ALL || value === first ? undefined : value })
      }
    >
      <SelectTrigger aria-label={label} className="max-w-full bg-card">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {all && <SelectItem value={ALL}>{all}</SelectItem>}
        {options.map(({ value, label, count }) => (
          <SelectItem key={value} value={value}>
            {label}
            {count !== undefined && (
              <span className="text-muted-foreground tabular-nums">{formatNumber(count)}</span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A few choices that all show at once. */
export function Choice({
  filters,
  name,
  label,
  options,
  standard = options[0]?.value,
}: {
  filters: Pick<Filters, "get" | "set">;
  name: string;
  label: string;
  options: Option[];
  /** What it is without a choice. */
  standard?: string;
}) {
  return (
    <Segments
      label={label}
      options={options}
      value={filters.get(name) ?? standard}
      onChange={(value) => filters.set({ [name]: value === standard ? undefined : value })}
    />
  );
}

/** The time that a report is about. */
export const TimeChoice = (given: { filters: Pick<Filters, "get" | "set">; standard: string }) => (
  <Choice {...given} name="time" label="How far back" options={TIMES} />
);

/** The same where the address does not keep what was chosen, as in a form. */
export function Segments({
  label,
  options,
  value: chosen,
  onChange,
}: {
  label: string;
  options: Option[];
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex w-fit max-w-full flex-wrap bg-muted p-[3px]"
    >
      {options.map(({ value, label, count }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === chosen}
          onClick={() => onChange(value)}
          className="flex h-6.5 items-center gap-1.5 px-2.5 font-medium whitespace-nowrap text-foreground/60 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-input/60"
        >
          {label}
          {count !== undefined && (
            <span className="font-normal text-muted-foreground tabular-nums">
              {formatNumber(count)}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** One page of a list, or why nothing is on it. */
export function Paged({
  filters,
  total,
  size,
  shown,
  none,
  children,
}: {
  filters: Pick<Filters, "turn" | "page">;
  total: number;
  size?: number;
  /** How many rows this page has. */
  shown: number;
  none: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel>
      {shown ? (
        <>
          {children}
          <Pager filters={filters} total={total} size={size} />
        </>
      ) : filters.page > 1 ? (
        <Nothing>
          The list has become shorter than this.{" "}
          <button type="button" onClick={() => filters.turn(1)} className={TEXT_LINK}>
            Go to its first page
          </button>
        </Nothing>
      ) : (
        none
      )}
    </Panel>
  );
}

/** Moves through a long list. */
function Pager({
  filters,
  total,
  size = PAGE,
}: {
  filters: Pick<Filters, "turn" | "page">;
  total: number;
  size?: number;
}) {
  const { page, turn } = filters;
  const pages = Math.max(1, Math.ceil(total / size));
  const first = (page - 1) * size + 1;
  if (total <= size && page === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-4 border-t px-4 py-2">
      <span className="text-muted-foreground tabular-nums">
        {formatNumber(first)}–{formatNumber(Math.min(first + size - 1, total))} of{" "}
        {formatNumber(total)}
      </span>
      <span className="flex items-center gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => turn(page - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Next page"
          disabled={page >= pages}
          onClick={() => turn(page + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </span>
    </nav>
  );
}
