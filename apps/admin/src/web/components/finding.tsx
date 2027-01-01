import type { ReactNode } from "react";
import type { Finding } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { OutLink } from "@/components/code";
import { Prose } from "@/components/prose";
import { Emojis, SeverityMark } from "@/components/review-bits";
import { State } from "@/components/state";
import { Written } from "@/components/written";
import type { Json } from "@/lib/api";
import { count } from "@/lib/format";
import { webUrl } from "@/lib/links";
import { OBJECTIONS, OUTCOME_WORDS } from "@/lib/review-words";

/** What auto review wrote in a comment, and what people made of it. */
export function FindingCard({
  finding,
  children,
}: {
  finding: Json<Finding>;
  /** Where it was found, on a page with more than one request. */
  children?: ReactNode;
}) {
  const { severity, outcome, objection, title, problem, fix, path, line, url } = finding;
  const { reactions, replies, because, model } = finding;
  return (
    <li className="grid gap-2 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <SeverityMark severity={severity} />
        <State word={OUTCOME_WORDS[outcome]} />
        <Emojis reactions={reactions} />
        {replies > 0 && <span className="text-muted-foreground">{count(replies, "answer")}</span>}
        {model && (
          <span title="The model that wrote it" className="ml-auto text-muted-foreground">
            <Model model={model} />
          </span>
        )}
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
      {(objection || because) && (
        <p className="max-w-3xl border-l-2 pl-3 leading-relaxed [overflow-wrap:anywhere]">
          {objection && `${OBJECTIONS[objection]}. `}
          {because && (
            <span className="text-muted-foreground">
              <Prose>{because}</Prose>
            </span>
          )}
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
