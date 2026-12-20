import { ArrowUpRightIcon } from "lucide-react";
import { useRepoLabel } from "@/lib/repo-label";
import { cn } from "@/lib/utils";

export function RepositoryLink({
  label,
  url,
  compact = false,
  fullPath = false,
}: {
  label: string;
  url: string | null | undefined;
  compact?: boolean;
  fullPath?: boolean;
}) {
  const shorten = useRepoLabel();
  const short = fullPath ? label : shorten(label);
  const text = (
    <span
      className={compact ? "truncate" : "min-w-0 wrap-anywhere text-foreground"}
      title={short === label ? undefined : label}
    >
      {short}
    </span>
  );
  if (!url || !/^https?:\/\//i.test(url)) return text;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "relative inline-flex min-w-0 items-center gap-0.5 underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring",
        !compact && "underline decoration-muted-foreground/50",
      )}
    >
      {text}
      <ArrowUpRightIcon className="size-3.5 shrink-0" />
    </a>
  );
}
