import { ChevronRightIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";

/** The column that everything on a page is in. It fades in whole. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · Agent Factory admin`;
  }, [title]);
  return (
    <div className="mx-auto grid w-full max-w-6xl animate-reveal grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 motion-reduce:animate-none md:px-8 md:py-8 print:block print:animate-none print:p-0">
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  above,
  actions,
}: {
  title: ReactNode;
  /** What the page shows, in a sentence or two. */
  description?: ReactNode;
  /** Where this page belongs. */
  above?: { label: string; to: string };
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="grid min-w-0 gap-1.5">
        {above && (
          <Link
            to={above.to}
            className="flex w-fit items-center gap-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            {above.label}
            <ChevronRightIcon className="size-3.5" />
          </Link>
        )}
        <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {description && (
          <div className="max-w-3xl leading-relaxed text-muted-foreground">{description}</div>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("grid grid-cols-[minmax(0,1fr)] gap-3", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="grid gap-0.5">
          <h2 className="text-sm font-medium">{title}</h2>
          {description && <p className="max-w-3xl text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A surface for things that belong together. On a phone it runs from edge to edge. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "bg-card ring-1 ring-foreground/10 max-md:-mx-4 max-md:ring-0 max-md:[border-block:1px_solid_var(--border)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Two of them side by side, where there is room. */
export const Columns = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">{children}</div>
);

/** What stands in place of a list that has nothing in it. */
export function Nothing({ children }: { children: ReactNode }) {
  return <p className="px-4 py-8 text-center text-balance text-muted-foreground">{children}</p>;
}
