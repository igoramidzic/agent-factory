import type { ReactNode } from "react";
import type { Finding, FindingOutcome } from "../../server/reviews";
import { OutLink } from "@/components/code";
import { Prose } from "@/components/prose";
import { Reactions, SeverityMark } from "@/components/review-bits";
import { State } from "@/components/state";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { webUrl } from "@/lib/links";
import { OUTCOME_WORDS } from "@/lib/words";

/** What auto review wrote in a comment. */
export function FindingCard({
  finding,
  outcome,
  children,
}: {
  finding: Json<Finding>;
  outcome: FindingOutcome;
  /** Where it was found, on a page with more than one request. */
  children?: ReactNode;
}) {
  const { severity, title, problem, fix, path, line, url, good, bad } = finding;
  return (
    <li className="grid gap-2 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <SeverityMark severity={severity} />
        <State word={OUTCOME_WORDS[outcome]} />
        <Reactions good={good} bad={bad} />
      </div>
      <h3 className="font-medium [overflow-wrap:anywhere]">
        <Prose>{title}</Prose>
      </h3>
      {children}
      <p className="text-muted-foreground">
        <Written>{`${path}:${line}`}</Written>
      </p>
      <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        <Prose>{problem}</Prose>
      </p>
      {fix && (
        <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">What to do: </span>
          <Prose>{fix}</Prose>
        </p>
      )}
      {webUrl(url) ? (
        <OutLink href={webUrl(url)} className="w-fit">
          Open the comment
        </OutLink>
      ) : (
        <p className="text-muted-foreground">It has no comment of its own on the code host.</p>
      )}
    </li>
  );
}
