import type { MemoryUpdate } from "@af/core/api-contract";
import { Link } from "react-router";
import { useMemories } from "@/hooks/use-memories";
import { errorMessage, counted } from "@/lib/format";

const count = (n: number) => counted(n, "memory", "memories");

/**
 * What a reply changed in memory. The chat keeps no copy of the texts, so these are the
 * memories as they are now, and one forgotten since is not shown.
 */
export function MemoryDetails({ update }: { update: MemoryUpdate }) {
  const { data, error } = useMemories();
  const saved = data?.memories.filter(({ id }) => update.saved.includes(id)) ?? [];
  const gone = data ? update.saved.length - saved.length : 0;
  return (
    <div className="grid grid-cols-1 gap-2 text-xs text-muted-foreground">
      {saved.length > 0 && (
        <ul aria-label="Saved memories" className="grid grid-cols-1 gap-1 text-foreground">
          {saved.map(({ id, text }) => (
            <li key={id} className="wrap-anywhere">
              {text}
            </li>
          ))}
        </ul>
      )}
      {!data && !error && update.saved.length > 0 && <p role="status">Loading memories…</p>}
      {error && <p role="alert">{errorMessage(error)}</p>}
      {gone > 0 && (
        <p>
          {count(gone)} from this reply {gone === 1 ? "is" : "are"} no longer saved.
        </p>
      )}
      {update.forgotten > 0 && <p>Forgot {count(update.forgotten)}.</p>}
      <Link
        to="/settings/memory"
        className="w-fit underline underline-offset-4 hover:text-foreground"
      >
        Manage memories
      </Link>
    </div>
  );
}
