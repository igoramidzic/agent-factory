import type { FileDiff } from "@af/core/api-contract";
import { FileIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { LineCounts } from "@/components/changes-panel";
import { Line, useGrowingLines } from "@/components/growing-lines";
import { countChanges, fileTree, inTreeOrder } from "@/lib/changes";
import { counted } from "@/lib/format";
import { cn } from "@/lib/utils";

/** This many are listed at first. One more than that is listed too, not hidden. */
const LISTED = 3;

const row =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";

/** The files a conversation changed, under the answer that did. Each opens its diff. */
export function EditedFiles({
  files,
  repository,
  arriving = false,
  onOpen,
}: {
  /** Named when a chat changed several. */
  repository?: string | undefined;
  files: readonly FileDiff[];
  /** It came in while the chat was open, so it grows line by line. */
  arriving?: boolean;
  /** Without a path, all of them. */
  onOpen: (path?: string) => void;
}) {
  const [all, setAll] = useState(false);
  const ordered = useMemo(() => inTreeOrder(fileTree(files)), [files]);
  const long = ordered.length > LISTED + 1;
  const more = long && !all;
  const listed = more ? ordered.slice(0, LISTED) : ordered;
  // The title is the first line, and the rest of a long list is offered in the last. What that
  // opens does not arrive, so it is not counted.
  const growing = useGrowingLines(1 + (long ? LISTED + 1 : ordered.length), arriving);
  // Lines that someone asked for are there at once.
  const delay = (line: number) => (all ? undefined : growing(line));
  const title = `Changed ${counted(files.length, "file")}${repository ? " in " + repository : ""}`;
  return (
    <section
      aria-label={title}
      className="animate-reveal border border-input bg-card text-[0.8125rem]"
    >
      <Line as="h2" delay={delay(0)} className="border-b font-medium">
        <button type="button" className={`${row} py-2.5`} onClick={() => onOpen()}>
          <span className="min-w-0 truncate">{title}</span>
          <LineCounts {...countChanges(files)} />
          <span className="ml-auto shrink-0 pl-2 font-normal text-muted-foreground">
            View changes
          </span>
        </button>
      </Line>
      <ul>
        {listed.map((file, index) => {
          const slash = file.path.lastIndexOf("/") + 1;
          return (
            <Line
              key={file.path}
              as="li"
              delay={delay(index + 1)}
              // The space at the ends of the list opens with its lines.
              className={cn(index === 0 && "pt-1", index === ordered.length - 1 && "pb-1")}
            >
              <button
                type="button"
                title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                className={row}
                onClick={() => onOpen(file.path)}
              >
                <FileIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="max-w-full shrink-0 truncate">{file.path.slice(slash)}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {file.path.slice(0, Math.max(0, slash - 1))}
                </span>
                {file.status === "deleted" && (
                  <span className="shrink-0 text-muted-foreground">Deleted</span>
                )}
                <LineCounts {...file} />
              </button>
            </Line>
          );
        })}
        {more && (
          <Line as="li" delay={delay(listed.length + 1)} className="pb-1">
            <button
              type="button"
              className={`${row} text-muted-foreground`}
              onClick={() => setAll(true)}
            >
              Show {ordered.length - listed.length} more
            </button>
          </Line>
        )}
      </ul>
    </section>
  );
}
