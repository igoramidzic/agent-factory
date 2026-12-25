import type { FileDiff } from "@af/core/api-contract";
import { FileIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { LineCounts } from "@/components/changes-panel";
import { countChanges, fileTree, inTreeOrder } from "@/lib/changes";

/** This many are listed at first. One more than that is listed too, not hidden. */
const LISTED = 6;

const row =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";

/** Ends a conversation with the files it changed. Each opens its diff. */
export function EditedFiles({
  files,
  repository,
  onOpen,
}: {
  /** Named when a chat changed several. */
  repository?: string | undefined;
  files: readonly FileDiff[];
  /** Without a path, all of them. */
  onOpen: (path?: string) => void;
}) {
  const [all, setAll] = useState(false);
  const ordered = useMemo(() => inTreeOrder(fileTree(files)), [files]);
  const listed = all || ordered.length <= LISTED + 1 ? ordered : ordered.slice(0, LISTED);
  const title = `Edited ${files.length} ${files.length === 1 ? "file" : "files"}${repository ? " in " + repository : ""}`;
  return (
    <section aria-label={title} className="mt-2 border border-input bg-card text-[0.8125rem]">
      <h2 className="border-b px-3 py-2 font-medium">{title}</h2>
      <ul className="pt-1">
        {listed.map((file) => {
          const slash = file.path.lastIndexOf("/") + 1;
          return (
            <li key={file.path}>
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
            </li>
          );
        })}
        {listed.length < ordered.length && (
          <li>
            <button
              type="button"
              className={`${row} text-muted-foreground`}
              onClick={() => setAll(true)}
            >
              Show {ordered.length - listed.length} more files
            </button>
          </li>
        )}
      </ul>
      <button type="button" className={`${row} mb-1`} onClick={() => onOpen()}>
        View changes <LineCounts {...countChanges(files)} />
      </button>
    </section>
  );
}
