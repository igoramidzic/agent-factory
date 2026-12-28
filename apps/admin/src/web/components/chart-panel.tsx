import { ChartColumnIcon, Table2Icon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Panel } from "@/components/page";
import { Button } from "@/components/ui/button";

/** A chart with its title. A button puts a table with the same numbers in its place. */
export function ChartPanel({
  title,
  description,
  legend,
  table,
  children,
}: {
  title: string;
  description?: ReactNode;
  legend?: ReactNode;
  /** Both get the ID of the title, which names them. */
  table: (heading: string) => ReactNode;
  children: (heading: string) => ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const heading = useId();
  const other = asTable ? "Show as a chart" : "Show as a table";
  return (
    <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-0.5">
          <h2 id={heading} className="text-sm font-medium">
            {title}
          </h2>
          {description && <p className="max-w-3xl text-muted-foreground">{description}</p>}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={other}
          title={other}
          onClick={() => setAsTable(!asTable)}
        >
          {asTable ? <ChartColumnIcon /> : <Table2Icon />}
        </Button>
      </div>
      {!asTable && legend}
      {asTable ? (
        <div className="-mx-4 max-h-96 overflow-y-auto border-t">{table(heading)}</div>
      ) : (
        children(heading)
      )}
    </Panel>
  );
}
