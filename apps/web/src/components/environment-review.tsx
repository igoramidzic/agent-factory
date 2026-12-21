import { GitCommitHorizontalIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";

interface ReviewProps {
  repositories: { slug: string; sha?: string; inspected: boolean; primary: boolean }[];
  onClose: () => void;
  onComplete: (skip: boolean) => void;
}

function RepositoryPins({ repositories }: Pick<ReviewProps, "repositories">) {
  return (
    <div className="grid gap-2.5">
      <p className="text-muted-foreground">
        These commits apply to setup. New chats refresh the pins for each repository.
      </p>
      {repositories.length ? (
        <ul aria-label="Setup repositories" className="divide-y border-y">
          {repositories.map(({ slug, sha, inspected, primary }, index) => (
            <li
              key={index + ":" + slug}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-medium wrap-anywhere">{slug}</span>
                {primary && (
                  <span className="shrink-0 border bg-muted px-1.5 py-0.5 text-[0.6875rem]">
                    Primary
                  </span>
                )}
              </div>
              {inspected && sha ? (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <GitCommitHorizontalIcon aria-hidden="true" className="size-4" />
                  Pinned to{" "}
                  <code title={sha} className="text-foreground">
                    {sha.slice(0, 8)}
                  </code>
                </span>
              ) : (
                <span className="flex items-center gap-1 text-warning">
                  <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  {inspected ? "Commit unavailable" : "Not inspected during setup"}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-warning">
          No repositories selected.
        </p>
      )}
    </div>
  );
}

export function EnvironmentReview({ repositories, onClose, onComplete }: ReviewProps) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => content.current?.focus({ preventScroll: true }), []);
  return (
    <section
      aria-labelledby={id}
      className="flex max-h-[min(24rem,48dvh)] min-w-0 flex-col overflow-y-auto border border-input bg-card text-xs/relaxed text-card-foreground"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 px-3 pt-2.5 sm:px-4">
        <h3 id={id} aria-live="polite" className="text-sm font-medium">
          Review repositories
        </h3>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Close review"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
      </header>
      <div
        ref={content}
        tabIndex={0}
        role="group"
        aria-labelledby={id}
        className="min-h-16 overflow-y-auto overscroll-contain px-3 py-3 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4"
      >
        <RepositoryPins repositories={repositories} />
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-2 px-3 pb-3 sm:px-4">
        <Button type="button" variant="ghost" onClick={() => onComplete(true)}>
          Skip
        </Button>
        <Button type="button" onClick={() => onComplete(false)}>
          Finish review
        </Button>
      </footer>
    </section>
  );
}
