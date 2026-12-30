import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What went wrong, read out as it shows. Nothing without an error. */
export function ErrorText({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className={cn("text-destructive", className)}>
      {errorMessage(error)}
    </p>
  );
}
