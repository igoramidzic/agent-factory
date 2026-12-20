import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GitCommitHorizontalIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";

type Access = "offline" | "approved";
interface ReviewProps {
  step: 0 | 1;
  access: Access;
  repositories: { slug: string; sha?: string; inspected: boolean; primary: boolean }[];
  onAccessChange: (value: Access) => void;
  onStepChange: (step: 0 | 1) => void;
  onClose: () => void;
  onComplete: (skip: boolean) => void;
}

const options = [
  {
    value: "offline",
    title: "Offline only",
    detail: "Use dependencies from the image or checkout.",
  },
  {
    value: "approved",
    title: "Approved pnpm mirror",
    detail: "Let the runner fetch an approved bundle for this lockfile if a mirror is configured.",
  },
] as const;

function AccessChoices({ access, onAccessChange }: Pick<ReviewProps, "access" | "onAccessChange">) {
  const id = useId();
  return (
    <div className="grid gap-3">
      <fieldset className="grid min-w-0 gap-1.5">
        <legend className="sr-only">Dependency access</legend>
        {options.map(({ value, title, detail }) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-2.5 border px-3 py-2 hover:bg-muted focus-within:ring-1 focus-within:ring-ring has-checked:border-foreground/60 has-checked:bg-muted/60"
          >
            <input
              type="radio"
              name={id}
              value={value}
              checked={access === value}
              aria-labelledby={id + value}
              aria-describedby={id + value + "-detail"}
              onChange={() => onAccessChange(value)}
              onKeyDown={(event) => {
                // The review may be mounted inside the chat form.
                if (event.key === "Enter") event.preventDefault();
              }}
              className="mt-0.5 size-3.5 shrink-0 accent-primary"
            />
            <span className="grid gap-0.5">
              <span id={id + value} className="font-medium">
                {title}
              </span>
              <span id={id + value + "-detail"} className="text-muted-foreground">
                {detail}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex items-start gap-2 text-muted-foreground">
        <ShieldCheckIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <p>
          Commands always run offline. Git access is limited to selected repositories. Saving this
          choice affects future chats only.
        </p>
      </div>
    </div>
  );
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

export function EnvironmentReview({
  step,
  access,
  repositories,
  onAccessChange,
  onStepChange,
  onClose,
  onComplete,
}: ReviewProps) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef(step);
  useEffect(() => {
    // The navigation arrow just used becomes disabled on the new step.
    if (previous.current !== step) content.current?.focus({ preventScroll: true });
    previous.current = step;
  }, [step]);
  return (
    <section
      aria-labelledby={id}
      className="flex max-h-[min(24rem,48dvh)] min-w-0 flex-col overflow-y-auto border border-input bg-card text-xs/relaxed text-card-foreground"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 px-3 pt-2.5 sm:px-4">
        <h3 id={id} aria-live="polite" className="text-sm font-medium">
          {step === 0 ? "Review dependency access" : "Review repositories"}
        </h3>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Previous review step"
            disabled={step === 0}
            onClick={() => onStepChange(0)}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="text-muted-foreground tabular-nums">{step + 1} of 2</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Next review step"
            disabled={step === 1}
            onClick={() => onStepChange(1)}
          >
            <ChevronRightIcon />
          </Button>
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
        key={step}
        ref={content}
        tabIndex={0}
        role="group"
        aria-labelledby={id}
        className="min-h-16 overflow-y-auto overscroll-contain px-3 py-3 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4"
      >
        {step === 0 ? (
          <AccessChoices access={access} onAccessChange={onAccessChange} />
        ) : (
          <RepositoryPins repositories={repositories} />
        )}
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-2 px-3 pb-3 sm:px-4">
        <Button type="button" variant="ghost" onClick={() => onComplete(true)}>
          Skip
        </Button>
        <Button type="button" onClick={() => onComplete(false)}>
          {step === 0 ? (
            <>
              Next <ArrowRightIcon data-icon="inline-end" />
            </>
          ) : (
            "Finish review"
          )}
        </Button>
      </footer>
    </section>
  );
}
