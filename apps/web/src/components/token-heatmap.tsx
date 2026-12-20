import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNow } from "@/hooks/use-now";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const shades = [
  "bg-foreground/[0.07]",
  "bg-positive/25",
  "bg-positive/50",
  "bg-positive/75",
  "bg-positive",
];
const weeks = 26;
const month = new Intl.DateTimeFormat("en", { month: "short" });
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const numbers = new Intl.NumberFormat("en");

function dayKey(day: Date) {
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
}

export function TokenHeatmap() {
  const { user, account } = useSession();
  const today = new Date(useNow(60_000));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data, isError, refetch } = useQuery({
    queryKey: ["token-usage", user.id, timeZone, dayKey(today)],
    queryFn: () => account.tokenUsage(timeZone),
    refetchInterval: 300_000,
  });
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const totals = new Map(data?.map(({ day, tokens }) => [day, tokens]));
  // Weeks run Sunday to Saturday. Use calendar arithmetic across daylight saving changes.
  const last = (weeks - 1) * 7 + today.getDay();
  const days = Array.from({ length: last + 1 }, (_, i) => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - last + i);
    const count = totals.get(dayKey(day)) ?? 0;
    return {
      day,
      count,
      label: `${date.format(day)} · ${numbers.format(count)} ${count === 1 ? "token" : "tokens"}`,
    };
  });
  const peak = Math.max(1, ...days.map((d) => d.count));
  const selected = hover ?? focus;
  return (
    <figure
      aria-label="Daily token usage"
      className="motion-safe:animate-reveal w-full max-w-[25rem] place-self-center font-mono text-[11px] text-muted-foreground select-none [@media(max-height:480px)]:hidden"
    >
      <div
        className="grid grid-flow-col grid-rows-7 gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0,1fr))` }}
        onMouseLeave={() => setHover(undefined)}
        onBlur={() => setFocus(undefined)}
      >
        {days.map(({ day, count, label }, i) => (
          <button
            key={dayKey(day)}
            type="button"
            aria-label={label}
            disabled={!data}
            style={{ animationDelay: `${Math.floor(i / 7) * 12}ms` }}
            tabIndex={i === (focus ?? last) ? 0 : -1}
            className={cn(
              "motion-safe:animate-usage-cell aspect-square outline-offset-1 enabled:cursor-pointer focus-visible:outline",
              shades[Math.ceil(4 * Math.sqrt(count / peak))],
              data && i === selected && "outline outline-foreground/60",
            )}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setFocus(i)}
            onClick={(e) => e.currentTarget.focus()}
            onKeyDown={(e) => {
              const offset: Record<string, number> = {
                ArrowUp: -1,
                ArrowDown: 1,
                ArrowRight: 7,
                ArrowLeft: -7,
                Home: -i,
                End: last - i,
              };
              const delta = offset[e.key];
              if (delta === undefined) return;
              e.preventDefault();
              setHover(undefined);
              const next = e.currentTarget.parentElement?.children[i + delta];
              if (next instanceof HTMLButtonElement) next.focus();
            }}
          />
        ))}
      </div>
      <div aria-hidden="true" className="relative mt-1 h-5">
        {days.map(
          ({ day }, i) =>
            i % 7 === 0 &&
            day.getDate() <= 7 &&
            i / 7 < weeks - 1 && (
              <span key={i} className="absolute" style={{ left: `${(100 * i) / 7 / weeks}%` }}>
                {month.format(day)}
              </span>
            ),
        )}
      </div>
      <div className="mt-2 text-center tabular-nums">
        {data ? (
          days[selected ?? last]?.label
        ) : isError ? (
          <button type="button" className="underline" onClick={() => void refetch()}>
            Usage unavailable · Retry
          </button>
        ) : (
          "Loading usage…"
        )}
      </div>
    </figure>
  );
}
