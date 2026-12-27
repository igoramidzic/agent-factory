import { formatAgo, formatRunning, formatTime, formatUntil } from "@/lib/format";
import { useNow } from "@/lib/now";

/** How long ago something was. The exact time shows on hover. */
export function Ago({ at, never = "Never" }: { at: string | null | undefined; never?: string }) {
  const now = useNow(10_000);
  if (!at) return never;
  return (
    <time dateTime={at} title={formatTime(at)} className="whitespace-nowrap">
      {/* The clock of the server can be a little ahead. */}
      {formatAgo(at, Math.max(now, Date.parse(at)))}
    </time>
  );
}

export function Until({ at }: { at: string }) {
  const now = useNow();
  return (
    <time dateTime={at} title={formatTime(at)} className="whitespace-nowrap tabular-nums">
      {formatUntil(at, now)}
    </time>
  );
}

/** How long something has been going on. */
export function Running({ since }: { since: string }) {
  const passed = useNow() - Date.parse(since);
  return (
    <time dateTime={since} title={`Since ${formatTime(since)}`} className="tabular-nums">
      {formatRunning(passed)}
    </time>
  );
}
