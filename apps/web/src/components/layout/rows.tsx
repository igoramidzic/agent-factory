import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A list of things to open or manage: plain rows on the page, without a box around them or
 * lines between them. Only the row pointed at is filled. The fill reaches past the text, which
 * stays in line with the rest of the page.
 */
export function Rows({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ul aria-label={label} className={cn("-mx-3 grid min-w-0 grid-cols-1", className)}>
      {children}
    </ul>
  );
}

/** One of them. A link or button that covers the row with `after:absolute after:inset-0` opens it. */
export function Row({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <li
      className={cn(
        "relative flex min-w-0 items-center gap-3 px-3 py-3 hover:bg-muted/60",
        className,
      )}
    >
      {children}
    </li>
  );
}
