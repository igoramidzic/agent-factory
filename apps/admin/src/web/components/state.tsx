import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Tone, Word } from "@/lib/words";

export const TONES: Record<Tone, string> = {
  good: "text-positive",
  bad: "text-negative",
  warn: "text-warning",
  busy: "text-info",
  quiet: "text-muted-foreground",
};

/** A state as an icon and a word. Colour alone never tells one from another. */
export function State({
  word,
  children,
  className,
}: {
  word: Word;
  /** In place of the word itself. */
  children?: ReactNode;
  className?: string;
}) {
  const { icon: Icon, label, tone, text } = word;
  const state = (
    <span className={cn("inline-flex items-start gap-1.5", className)}>
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          TONES[tone],
          tone === "busy" && "animate-breathe motion-reduce:animate-none",
        )}
      />
      <span className={children ? "min-w-0" : "whitespace-nowrap"}>{children ?? label}</span>
    </span>
  );
  return text ? <Hint text={text}>{state}</Hint> : state;
}

/** More about something, on hover, on focus and for a screen reader. */
export function Hint({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="relative z-10 inline-flex cursor-help text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="text-pretty">{text}</TooltipContent>
    </Tooltip>
  );
}

/** What a word means, on hover and for a screen reader. */
export const Explained = ({ text, children }: { text: ReactNode; children: ReactNode }) => (
  <Hint text={text}>
    <span className="underline decoration-dotted underline-offset-4">{children}</span>
  </Hint>
);
