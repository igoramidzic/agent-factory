import { ChevronRightIcon } from "lucide-react";
import type { ChangedFileOfTest, TestCaseDetail } from "@af/admin-api";
import { Nothing, Panel } from "@/components/page";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { count, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

type File = Json<ChangedFileOfTest>;
type Bugs = Json<TestCaseDetail>["planted"];

const lineKey = (path: string, side: "old" | "new", line: number) => `${side} ${line} ${path}`;

/** The changed files, with a mark on each line that a planted bug can be seen from. */
export function Change({ changed, planted }: { changed: File[]; planted: Bugs }) {
  const marks = new Map<string, number>();
  planted.forEach(({ places }, index) => {
    for (const { path, side, line } of places)
      if (!marks.has(lineKey(path, side, line))) marks.set(lineKey(path, side, line), index + 1);
  });
  const others = changed.filter(({ lines }) => !lines);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {changed.map(
        (file) => file.lines && <FileChange key={file.path} file={file} marks={marks} />,
      )}
      {others.length > 0 && (
        <Panel>
          <Nothing>
            {count(others.length, "more file")} with{" "}
            {formatNumber(others.reduce((sum, { added }) => sum + added, 0))} new lines, which only
            make the change bigger.
          </Nothing>
        </Panel>
      )}
    </div>
  );
}

function FileChange({ file, marks }: { file: File; marks: Map<string, number> }) {
  const { path, status, added, removed, lines } = file;
  const markOf = ({ old, new: now }: NonNullable<File["lines"]>[number]) =>
    (now && marks.get(lineKey(path, "new", now))) || (old && marks.get(lineKey(path, "old", old)));
  return (
    <Panel>
      <Collapsible defaultOpen>
        <CollapsibleTrigger className="w-full items-start gap-2 px-4 py-2 hover:bg-foreground/[0.03] focus-visible:ring-inset">
          <ChevronRightIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
          />
          <Written className="min-w-0 flex-1">{path}</Written>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {status === "added" ? "new, " : status === "removed" ? "removed, " : ""}
            {added > 0 && `+${formatNumber(added)}`} {removed > 0 && `−${formatNumber(removed)}`}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="overflow-x-auto border-t font-mono text-[0.8125rem] leading-5">
            {lines!.map((line, index) => {
              const { old, new: now, text } = line;
              const bug = markOf(line);
              const hunk = !old && !now;
              return (
                <div
                  key={index}
                  className={cn(
                    "flex w-max min-w-full border-l-2 border-transparent",
                    hunk
                      ? "bg-muted/60 text-muted-foreground"
                      : !old
                        ? "bg-positive/10"
                        : !now && "bg-negative/10",
                    bug && "border-foreground",
                  )}
                >
                  {[old, now].map((number, side) => (
                    <span
                      key={side}
                      className="w-11 shrink-0 pr-2 text-right text-muted-foreground select-none max-sm:first:hidden"
                    >
                      {number}
                    </span>
                  ))}
                  <span className="pr-4 whitespace-pre">{text}</span>
                  {bug && (
                    <span className="sticky right-0 ml-auto bg-foreground px-1.5 font-sans whitespace-nowrap text-background">
                      Bug {bug}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Panel>
  );
}
