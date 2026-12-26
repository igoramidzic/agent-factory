import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/format";

/** In place of a list or page that did not load. */
export function LoadError({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  return (
    <div className="grid justify-items-start gap-2">
      <p role="alert" className="text-destructive">
        {errorMessage(error)}
      </p>
      <Button variant="outline" type="button" onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}
