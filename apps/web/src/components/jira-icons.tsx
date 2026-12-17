import type { JiraBoard, JiraFields } from "@af/core/api-contract";
import { Bookmark, Bug, Check, ChevronsDown, ChevronsUp, Equal, UserRound } from "lucide-react";
type Person = JiraBoard["people"][number];
export function Avatar({ person, you }: { person?: Person; you?: boolean }) {
  const name = person?.name || "Unassigned";
  const parts = name
    .replace(/ \(you\)$/, "")
    .trim()
    .split(/\s+/);
  const tone =
    you || name.endsWith(" (you)")
      ? 0
      : 1 + (Array.from(name).reduce((n, c) => n + c.charCodeAt(0), 0) % 5);
  return (
    <span title={name} className={"j-avatar " + (person ? "tone-" + tone : "")}>
      {person ? (
        (parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")
      ) : (
        <UserRound size={15} />
      )}
    </span>
  );
}

export function Priority({ priority }: { priority: JiraFields["priority"] }) {
  const Icon = { High: ChevronsUp, Medium: Equal, Low: ChevronsDown }[priority];
  return (
    <span className={"j-priority " + priority} title={priority + " priority"}>
      <Icon size={16} strokeWidth={2.75} />
    </span>
  );
}

export function Kind({ kind }: { kind: JiraFields["kind"] }) {
  const Icon = { Story: Bookmark, Bug, Task: Check }[kind];
  return (
    <span className={"j-kind " + kind} aria-label={kind} title={kind}>
      <Icon size={12} strokeWidth={3} />
    </span>
  );
}
