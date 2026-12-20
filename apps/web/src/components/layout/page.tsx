import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The page column: the header uses the same width, so everything lines up. A page
 * shows nothing until what it is about has arrived, then fades in whole.
 */
export function Page({
  children,
  className,
  reveal = true,
}: {
  children: ReactNode;
  className?: string;
  /** Off where something on it is already on screen, such as the chat box carried over. */
  reveal?: boolean;
}) {
  return (
    <div
      className={cn(
        "mx-auto grid w-full max-w-5xl gap-6 px-4 py-6 md:px-6",
        reveal && "animate-reveal motion-reduce:animate-none",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between", className)}
    >
      <div className="grid min-w-0 gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
