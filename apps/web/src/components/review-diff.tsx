import type { ReviewAnchor, ReviewDiff } from "@af/core/api-contract";
import { useState } from "react";
import { cn } from "@/lib/utils";

export function anchorId(a: ReviewAnchor) {
  return "diff-" + a.side + "-" + a.line + "-" + encodeURIComponent(a.path);
}
export function jump(id: string) {
  const element = document.getElementById(id);
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "center" });
}
export function ReviewPatch({ file, index }: { file: ReviewDiff["files"][number]; index: number }) {
  const [selected, setSelected] = useState("");
  return (
    <section className="min-w-0 border focus-visible:ring-1" id={"file-" + index} tabIndex={-1}>
      <h3 className="flex flex-wrap items-baseline gap-x-2 bg-muted/60 p-2 text-xs">
        <span className="text-muted-foreground">{file.status}</span>
        <code className="wrap-anywhere">
          {file.oldPath === file.newPath ? file.newPath : file.oldPath + " → " + file.newPath}
        </code>
      </h3>
      {file.omitted && <p className="p-3 text-xs text-muted-foreground">Patch {file.omitted}</p>}
      <div className="overflow-x-auto font-mono text-xs">
        {file.lines.map((line, i) => (
          <div
            key={i}
            className={cn(
              "flex w-max min-w-full leading-5",
              !line.new && !line.old
                ? "bg-info/10 text-muted-foreground"
                : !line.old
                  ? "bg-positive/10"
                  : !line.new
                    ? "bg-negative/10"
                    : "",
              (["old", "new"] as const).some((side) => selected === side + i) && "bg-primary/20",
            )}
          >
            {(["old", "new"] as const).map((side) => {
              const n = line[side];
              const path = side === "old" ? file.oldPath : file.newPath;
              return n ? (
                <button
                  key={side}
                  className="w-12 shrink-0 pr-2 text-right text-muted-foreground hover:underline focus:bg-primary/20"
                  id={anchorId({ side, path, line: n })}
                  aria-label={side + " " + path + " line " + n}
                  aria-pressed={selected === side + i}
                  onClick={() => setSelected(side + i)}
                >
                  {n}
                </button>
              ) : (
                <span className="w-12 shrink-0" key={side} />
              );
            })}
            <span className="whitespace-pre pr-3">{line.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
