import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Why something that was asked for did not happen. */
export const Refusal = ({ error, className }: { error: unknown; className?: string }) =>
  error ? (
    <p role="alert" className={cn("text-destructive", className)}>
      {errorMessage(error)}
    </p>
  ) : null;
