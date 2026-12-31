import { PlayIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";

/**
 * What is about to start, and the button that starts it. It stays in view: beside the choices where
 * there is room for it, and above them elsewhere. It belongs in a form of the class `WITH_START`.
 */
export function StartBox({
  label,
  size,
  children,
  lines,
  missing,
  pending,
  error,
}: {
  label: string;
  /** How much it will do, such as "12 reviews". */
  size: string;
  /** What with, and what it takes. */
  children: ReactNode;
  /** What else is chosen, where there is room for it. */
  lines: ReactNode;
  /** Why it cannot start like this. */
  missing: string | undefined;
  pending: boolean;
  error: Error | null;
}) {
  return (
    <aside
      aria-label={label}
      className="sticky top-0 z-10 -mx-4 lg:top-11 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y-2 border-foreground bg-card px-4 py-3 max-xl:order-first md:-mx-8 md:px-8 xl:top-17 xl:mx-0 xl:grid xl:grid-cols-[minmax(0,1fr)] xl:gap-5 xl:border-2 xl:p-5"
    >
      <div role="status" className="grid min-w-0 flex-1 gap-0.5 xl:gap-1.5">
        {missing ? (
          <p className="text-sm font-medium">{missing}</p>
        ) : (
          <>
            <p className="text-lg font-semibold tracking-tight tabular-nums xl:text-3xl">{size}</p>
            {children}
          </>
        )}
      </div>
      <dl className="grid gap-1.5 border-t pt-4 max-xl:hidden">{lines}</dl>
      <Button
        type="submit"
        size="lg"
        disabled={!!missing || pending}
        className="h-10 px-5 text-sm xl:h-11"
      >
        <PlayIcon />
        {pending ? "Starting…" : "Start"}
      </Button>
      <Refusal error={error} className="max-xl:w-full" />
    </aside>
  );
}

/** Of the form, whose choices are its first child and whose box is its second. */
export const WITH_START =
  "grid grid-cols-[minmax(0,1fr)] items-start gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]";

export const StartLine = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere] tabular-nums">
      {children}
    </dd>
  </div>
);
