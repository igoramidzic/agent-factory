import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import type { ChatSetup } from "@af/admin-api";
import { Panel } from "@/components/page";
import { Checkbox } from "@/components/ui/checkbox";
import type { Json } from "@/lib/api";
import { listOf } from "@/lib/evaluations";
import { cn } from "@/lib/utils";

type Setup = Json<ChatSetup>;

/** The test chats by what they are about. Each says what has to hold once it is over. */
export function TestChoice({
  areas,
  tests,
  chosen,
  onChange,
}: Pick<Setup, "areas" | "tests"> & {
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
}) {
  const [open, setOpen] = useState(new Set<string>());
  const choose = (some: Setup["tests"], on: boolean) => {
    const after = new Set(chosen);
    for (const { id } of some)
      if (on) after.add(id);
      else after.delete(id);
    onChange(after);
  };
  const unfold = (area: string) =>
    setOpen((before) => {
      const after = new Set(before);
      if (!after.delete(area)) after.add(area);
      return after;
    });
  return (
    <Panel>
      <ul className="divide-y">
        {areas.map(({ id: area, name }) => {
          const mine = tests.filter((test) => test.area === area);
          const taken = mine.filter(({ id }) => chosen.has(id));
          const shown = open.has(area);
          return (
            <li key={area}>
              <div className="flex items-start">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-3 pl-4">
                  <Checkbox
                    className="mt-0.5"
                    checked={taken.length === mine.length || (taken.length > 0 && "indeterminate")}
                    onCheckedChange={(on) => choose(mine, on === true)}
                  />
                  <span className="min-w-0 font-medium">{name}</span>
                </label>
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-label={`The test chats of ${name}`}
                  onClick={() => unfold(area)}
                  className="flex cursor-pointer items-center gap-1.5 self-stretch px-4 text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {taken.length} of {mine.length}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={cn("size-4 transition-transform", shown && "rotate-90")}
                  />
                </button>
              </div>
              {shown && (
                <ul className="border-t bg-muted/30 py-1">
                  {mine.map((test) => (
                    <li key={test.id}>
                      <label className="flex cursor-pointer items-start gap-3 py-1.5 pr-4 pl-11 hover:bg-foreground/[0.03]">
                        <Checkbox
                          className="mt-0.5"
                          checked={chosen.has(test.id)}
                          onCheckedChange={(on) => choose([test], on === true)}
                        />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          {test.title}
                          <span className="block text-muted-foreground">
                            {/* What a long one wants says more than what is checked in it. */}
                            {(test.talk?.topics.map(({ text }) => text) ?? test.checks)
                              .map((text) => text.replace(/\.$/, ""))
                              .join(". ")}
                            .{test.needs.length > 0 && ` It needs ${listOf(test.needs)}.`}
                          </span>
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
