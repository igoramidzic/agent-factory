/** Parts of the chats' pages. */

import type { UsagePeriod } from "@af/admin-api";
import { modelNames } from "@af/core/model-name";
import type { Part } from "@/components/bars";
import type { Json } from "@/lib/api";

/** What became of the turns, for a chart. */
export const TURNS: Part<Json<UsagePeriod>>[] = [
  {
    label: "Answered",
    value: ({ turns, failed, stopped }) => turns - failed - stopped,
    className: "bg-chart-1",
  },
  { label: "Stopped", value: ({ stopped }) => stopped, className: "bg-chart-3" },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];

/** Who, by name, with the address for those that share one. */
export function Person({
  person,
  email,
  subagent = false,
}: {
  person: string;
  email: string;
  subagent?: boolean;
}) {
  return (
    <span title={email} className="[overflow-wrap:anywhere]">
      {person || email}{" "}
      {subagent && <span className="block text-muted-foreground">a subagent</span>}
    </span>
  );
}

/** A model by its name. Its ID, which says who serves it, shows on hover. */
export function Model({
  model,
  among = [],
}: {
  model: string | null;
  /** The others beside it. One with the same name is told apart by who serves it. */
  among?: (string | null)[];
}) {
  if (!model) return <span className="text-muted-foreground">Default</span>;
  const names = modelNames([model, ...among.filter((one) => one !== null)]);
  return (
    <span title={model} className="[overflow-wrap:anywhere] sm:whitespace-nowrap">
      {names.get(model)}
    </span>
  );
}
