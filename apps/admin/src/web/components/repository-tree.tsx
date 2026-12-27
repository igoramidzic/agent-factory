/** The groups and repositories of the code hosts, to tick. Each group loads when it is opened. */

import { ChevronRightIcon, FolderIcon } from "lucide-react";
import { useState } from "react";
import type { ChoiceArea, RepositoryRef } from "@af/admin-api";
import type { HostFolder, RepositoryChoice } from "@af/core";
import { coverage, withCoverage } from "@af/core/scopes";
import { HostIcon } from "@/components/code";
import { SearchBox } from "@/components/filters";
import { Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useApi } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { HOSTS } from "@/lib/links";
import { cn } from "@/lib/utils";

type Host = RepositoryRef["provider"];

interface Picking {
  area: ChoiceArea;
  host: Host;
  choice: RepositoryChoice;
  onChange: (choice: RepositoryChoice) => void;
}

export function RepositoryTree({ hosts, ...picking }: Omit<Picking, "host"> & { hosts: Host[] }) {
  const [text, setText] = useState("");
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-3">
      <SearchBox
        filters={{ get: () => text, set: ({ q }) => setText(q ?? "") }}
        label="Find a group or repository"
        className="sm:w-full"
      />
      {hosts.map((host) => (
        <Panel key={host}>
          <h3 className="flex items-center gap-2 border-b px-3 py-2 font-medium">
            <HostIcon provider={host} />
            <span aria-hidden="true">{HOSTS[host]}</span>
          </h3>
          <div className="max-h-[60vh] overflow-y-auto py-1">
            {text ? (
              <Entries key={text} {...picking} host={host} ask={{ text }} />
            ) : (
              <Entries {...picking} host={host} ask={{ path: null }} />
            )}
          </div>
        </Panel>
      ))}
    </div>
  );
}

/** What is in a group, what is at the top, or what was found. */
function Entries({
  ask,
  level = 0,
  ...picking
}: Picking & { ask: { path: string | null } | { text: string }; level?: number }) {
  const { area, host } = picking;
  const found = "text" in ask;
  const query = useApi<HostFolder>(
    `/${area}/choice/${found ? "find" : "open"}`,
    { host, ...ask },
    { keep: false },
  );
  const { data, error, refetch } = query;
  const inset = { paddingLeft: `${level * 1.25 + 0.75}rem` };
  if (error)
    return (
      <div style={inset} className="grid justify-items-start gap-2 py-2 pr-3">
        <p role="alert" className="max-w-xl text-muted-foreground">
          {errorMessage(error)}
        </p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!data)
    return (
      <p role="status" style={inset} className="py-1.5 text-muted-foreground">
        Loading…
      </p>
    );
  const { groups, repositories, partial } = data;
  if (!groups.length && !repositories.length)
    return (
      <p style={inset} className="py-1.5 text-muted-foreground">
        {found ? "Nothing has this in its path." : "There is nothing in it."}
      </p>
    );
  return (
    <ul>
      {groups.map((path) => (
        <Entry key={`${path}/`} {...picking} path={path} level={level} whole={found} group />
      ))}
      {repositories.map((path) => (
        <Entry key={path} {...picking} path={path} level={level} whole={found} />
      ))}
      {partial && (
        <li style={inset} className="py-1.5 pr-3 text-muted-foreground">
          There is more than fits here.{" "}
          {found ? "Type more of its name." : "Find the rest by name."}
        </li>
      )}
    </ul>
  );
}

function Entry({
  path,
  level,
  whole,
  group = false,
  ...picking
}: Picking & {
  path: string;
  level: number;
  /** Shows the whole path, where what is around it does not say the rest. */
  whole: boolean;
  group?: boolean;
}) {
  const { host, choice, onChange } = picking;
  const [open, setOpen] = useState(false);
  const covered = coverage(choice[host], path);
  const name = whole ? path : path.slice(path.lastIndexOf("/") + 1);
  return (
    <li>
      <div
        style={{ paddingLeft: `${level * 1.25 + 0.5}rem` }}
        className="flex min-h-8 items-center gap-2 pr-3 hover:bg-foreground/[0.04]"
      >
        <Checkbox
          aria-label={path}
          checked={covered === "some" ? "indeterminate" : covered === "all"}
          onCheckedChange={(wanted) =>
            onChange({ ...choice, [host]: withCoverage(choice[host], path, wanted === true) })
          }
        />
        {group ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Open ${path}`}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 self-stretch text-left outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
          </button>
        ) : (
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
        )}
      </div>
      {open && <Entries {...picking} ask={{ path }} level={level + 1} />}
    </li>
  );
}
