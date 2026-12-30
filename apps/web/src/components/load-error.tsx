import { ErrorText } from "@/components/error-text";
import { Button } from "@/components/ui/button";

/** In place of a list or page that did not load. */
export function LoadError({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  return (
    <div className="grid justify-items-start gap-2">
      <ErrorText error={error} />
      <Button variant="outline" type="button" onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}
