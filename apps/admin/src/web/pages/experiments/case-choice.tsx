import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import type { Setup } from "@af/admin-api";
import { Panel } from "@/components/page";
import { Checkbox } from "@/components/ui/checkbox";
import type { Json } from "@/lib/api";
import { count, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

type Test = Json<Setup>["cases"][number];

const SIZES = "The same bugs in ever larger changes";

/** The pull requests by codebase. Those that only differ in their size stand apart, at the end. */
function groupsOf(cases: Test[]) {
  const groups = new Map<string, Test[]>();
  for (const test of cases.toSorted((a, b) => Number(a.size !== null) - Number(b.size !== null))) {
    const name = test.size === null ? test.codebase : SIZES;
    groups.set(name, [...(groups.get(name) ?? []), test]);
  }
  return [...groups];
}

export function CaseChoice({
  cases,
  chosen,
  onChange,
}: {
  cases: Test[];
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
}) {
  const [open, setOpen] = useState(new Set<string>());
  const choose = (tests: Test[], on: boolean) => {
    const after = new Set(chosen);
    for (const { id } of tests)
      if (on) after.add(id);
      else after.delete(id);
    onChange(after);
  };
  return (
    <Panel>
      <ul className="divide-y">
        {groupsOf(cases).map(([name, tests]) => {
          const taken = tests.filter(({ id }) => chosen.has(id));
          const shown = open.has(name);
          const bugs = tests.reduce((sum, test) => sum + test.bugs, 0);
          return (
            <li key={name}>
              <div className="flex items-start">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-3 pl-4">
                  <Checkbox
                    className="mt-0.5"
                    checked={taken.length === tests.length || (taken.length > 0 && "indeterminate")}
                    onCheckedChange={(on) => choose(tests, on === true)}
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{name}</span>
                    <span className="block text-muted-foreground">
                      {name === SIZES
                        ? "Shows how big a change a model can handle. The largest ones take many tokens."
                        : `${count(tests.length, "pull request")} with ${count(bugs, "bug")}`}
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-label={`The pull requests of ${name}`}
                  onClick={() =>
                    setOpen((before) => {
                      const after = new Set(before);
                      if (!after.delete(name)) after.add(name);
                      return after;
                    })
                  }
                  className="flex cursor-pointer items-center gap-1.5 self-stretch px-4 text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {taken.length} of {tests.length}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={cn("size-4 transition-transform", shown && "rotate-90")}
                  />
                </button>
              </div>
              {shown && (
                <ul className="border-t bg-muted/30 py-1">
                  {tests.map((test) => (
                    <li key={test.id}>
                      <label className="flex cursor-pointer items-start gap-3 py-1.5 pr-4 pl-11 hover:bg-foreground/[0.03]">
                        <Checkbox
                          className="mt-0.5"
                          checked={chosen.has(test.id)}
                          onCheckedChange={(on) => choose([test], on === true)}
                        />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          {test.title}
                        </span>
                        <span className="shrink-0 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                          {formatNumber(test.lines)} lines,{" "}
                          {test.bugs ? count(test.bugs, "bug") : "no bug"}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
