import type { TaskDto } from "@af/core/api-contract";
import { ZapIcon } from "lucide-react";

function Source({
  source,
  followUp = false,
}: {
  source: TaskDto["startSource"];
  followUp?: boolean;
}) {
  if (!source) return null;
  const automatic = source === "automatic";
  return (
    <span
      className={
        automatic
          ? "inline-flex items-center gap-1 bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
          : "text-muted-foreground"
      }
    >
      {automatic && <ZapIcon className="size-3" aria-hidden="true" />}
      {automatic ? "Automatic" : "Manual"}
      {followUp ? " follow-up" : ""}
    </span>
  );
}

export function TaskOrigin({ task }: { task: TaskDto }) {
  return (
    <>
      <Source source={task.startSource} />
      <Source source={task.followUpSource} followUp />
    </>
  );
}
