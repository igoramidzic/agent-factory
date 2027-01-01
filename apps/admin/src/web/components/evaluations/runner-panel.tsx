import type { ReactNode } from "react";
import { Panel } from "@/components/page";

/** What is wrong with whoever runs evaluations. `said`: the end of its log. */
export function RunnerPanel({
  title,
  text,
  said,
}: {
  title: ReactNode;
  text: ReactNode;
  said: string[];
}) {
  return (
    <Panel className="grid gap-3 border-l-2 border-warning p-4 max-md:[border-inline:0]">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">{text}</p>
      </div>
      {said.length > 0 && (
        <pre className="max-h-48 overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {said.join("\n")}
        </pre>
      )}
    </Panel>
  );
}
