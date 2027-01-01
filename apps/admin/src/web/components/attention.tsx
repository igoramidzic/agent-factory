import { ArrowRightIcon, CircleAlertIcon, OctagonXIcon, type LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router";
import type { Area } from "@af/admin-api";
import { Panel } from "@/components/page";
import type { Item } from "@/lib/attention";
import { useOverview } from "@/lib/overview";
import { cn } from "@/lib/utils";

export const ATTENTION: Record<
  Item["tone"],
  { icon: LucideIcon; className: string; label: string }
> = {
  bad: { icon: OctagonXIcon, className: "text-negative", label: "Does not work" },
  warn: { icon: CircleAlertIcon, className: "text-warning", label: "Worth a look" },
};

/** What somebody should look at. Nothing, where all is well. */
export function Attention({ items }: { items: Item[] }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby="attention" className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h2 id="attention" className="text-sm font-medium">
        {items.length === 1 ? "One thing needs a look" : `${items.length} things need a look`}
      </h2>
      <Panel>
        <ul className="divide-y">
          {items.map(({ tone, title, text, to }) => {
            const { icon: Icon, className, label } = ATTENTION[tone];
            return (
              <li
                key={title}
                className="relative flex items-start gap-3 px-4 py-3 hover:bg-foreground/[0.03]"
              >
                <span title={label}>
                  <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", className)} />
                  <span className="sr-only">{label}: </span>
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <Link
                    to={to}
                    className="font-medium outline-none [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
                  >
                    {title}
                  </Link>
                  <p className="max-w-3xl [overflow-wrap:anywhere] text-muted-foreground">{text}</p>
                </div>
                <ArrowRightIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              </li>
            );
          })}
        </ul>
      </Panel>
    </section>
  );
}

/**
 * What needs a look on this page, unless the page says so itself. The navigation leads here with a
 * few words, and this has the whole of it.
 */
export function AttentionHere() {
  const { pathname } = useLocation();
  const items = useOverview().items.filter(
    ({ to, explained }) => !explained && to.split("?")[0] === pathname,
  );
  if (!items.length) return null;
  return (
    <Panel className="divide-y print:hidden">
      {items.map(({ tone, title, text }) => {
        const { icon: Icon, className, label } = ATTENTION[tone];
        return (
          <div key={title} className="flex items-start gap-3 px-4 py-3">
            <Icon aria-label={label} className={cn("mt-0.5 size-4 shrink-0", className)} />
            <div className="grid min-w-0 gap-0.5">
              <h2 className="font-medium [overflow-wrap:anywhere]">{title}</h2>
              <p className="max-w-3xl [overflow-wrap:anywhere] text-muted-foreground">{text}</p>
            </div>
          </div>
        );
      })}
    </Panel>
  );
}

/** That of one part, on its own page. */
export const AttentionIn = ({ area }: { area: Area }) => (
  <Attention items={useOverview().items.filter((item) => item.area === area)} />
);
