import { Link } from "react-router";
import type { ChatTry } from "@af/admin-api";
import { TONES } from "@/components/state";
import type { Json } from "@/lib/api";
import { tryWord } from "@/lib/chat-evaluations/words";
import { to, type ChatTrialTab } from "@/lib/links";
import { cn } from "@/lib/utils";

/** The tries of one test chat. Each leads to its conversation. */
export function TryLinks({
  title,
  tries,
  current,
  tab,
}: {
  title: string;
  tries: Json<Omit<ChatTry, "repeat">>[];
  /** The one whose page this is. */
  current?: string;
  /** What to show of the one that is chosen. */
  tab?: ChatTrialTab;
}) {
  return (
    <span className="flex flex-wrap gap-1">
      {tries.map((one, index) => {
        const { icon: Icon, label, tone } = tryWord(one);
        const text = `${title}, try ${index + 1}: ${label}`;
        return (
          <Link
            key={one.id}
            to={to.chatTrial(one.id, tab)}
            aria-label={text}
            title={text}
            aria-current={one.id === current ? "page" : undefined}
            className="relative z-10 flex h-6 min-w-9 items-center justify-center ring-1 ring-foreground/15 outline-none ring-inset hover:ring-2 hover:ring-foreground/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:ring-2 aria-[current]:ring-foreground"
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "size-3.5",
                TONES[tone],
                tone === "busy" && "animate-breathe motion-reduce:animate-none",
              )}
            />
          </Link>
        );
      })}
    </span>
  );
}
