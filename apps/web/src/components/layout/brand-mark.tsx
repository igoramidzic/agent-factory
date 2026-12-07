import { cn } from "@/lib/utils";

/** A factory roofline on a 16-unit grid, crisp at favicon sizes. Keep in sync with public/favicon.svg. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className={cn("size-6 shrink-0", className)}
    >
      <rect width="16" height="16" className="fill-primary" />
      <path d="M3 13V7l3 2V7l3 2V3h4v10z" className="fill-primary-foreground" />
    </svg>
  );
}
