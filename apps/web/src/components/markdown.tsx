import ReactMarkdown, { type Components, type Options } from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";
import { useContext } from "react";
import { RevealFrom } from "@/components/reveal";
import { rehypeRevealWords } from "@/lib/reveal";
import { cn } from "@/lib/utils";

/** Sized for the activity: small text, tight spacing, code in the mono face. */
const components: Components = {
  p: ({ node: _node, ...props }) => <p className="whitespace-pre-wrap" {...props} />,
  a: ({ node: _node, href, ...props }) =>
    href && /^\/jira\?issue=[1-9]\d*$/.test(href) ? (
      <Link {...props} to={href} className="underline underline-offset-4" />
    ) : (
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-4"
      />
    ),
  h1: ({ node: _node, ...props }) => <h3 className="font-semibold" {...props} />,
  h2: ({ node: _node, ...props }) => <h3 className="font-semibold" {...props} />,
  h3: ({ node: _node, ...props }) => <h3 className="font-semibold" {...props} />,
  h4: ({ node: _node, ...props }) => <h4 className="font-medium" {...props} />,
  ul: ({ node: _node, ...props }) => <ul className="grid list-disc gap-0.5 pl-4" {...props} />,
  ol: ({ node: _node, ...props }) => <ol className="grid list-decimal gap-0.5 pl-4" {...props} />,
  li: ({ node: _node, ...props }) => <li className="pl-0.5" {...props} />,
  blockquote: ({ node: _node, ...props }) => (
    <blockquote className="border-l-2 pl-3 text-muted-foreground" {...props} />
  ),
  // Not loaded: the agents write what a task's repository tells them to, and a picture's
  // address could carry what they read to any server the moment the page opens.
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <a href={src} target="_blank" rel="noreferrer" className="underline underline-offset-4">
        {alt || src}
      </a>
    ) : null,
  hr: () => <hr className="border-border" />,
  pre: ({ node: _node, ...props }) => (
    <pre
      className="max-h-72 overflow-auto bg-muted p-2.5 font-mono text-[0.9em] leading-relaxed [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[1em]"
      {...props}
    />
  ),
  code: ({ node: _node, className, ...props }) => (
    <code className={cn("bg-muted px-1 py-px font-mono text-[0.9em]", className)} {...props} />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto">
      <table className="border-collapse" {...props} />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th className="border px-2 py-1 text-left font-medium" {...props} />
  ),
  td: ({ node: _node, ...props }) => <td className="border px-2 py-1 align-top" {...props} />,
};

export function MarkdownPreview({
  text,
  multiline = false,
  className,
}: {
  text: string;
  multiline?: boolean;
  /** In place of the one line or four it is otherwise cut to. */
  className?: string;
}) {
  // GitLab excerpts can end in the middle of a hidden comment.
  const visible = text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?\s*>/gi, " ")
    .trim();
  if (!visible) return null;

  return (
    <span className={className ?? (multiline ? "line-clamp-4 wrap-anywhere" : "min-w-0 truncate")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        allowedElements={["strong", "em", "del", "code", "br"]}
        unwrapDisallowed
        components={{ code: components.code, br: () => " " }}
      >
        {visible}
      </ReactMarkdown>
    </span>
  );
}

/**
 * A review comment as its author sees it on the code host: without hidden comments and
 * the layout tags that Markdown here would print as text.
 */
export function commentText(body: string): string {
  return body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<\/?(?:details|summary|p|div|span|sub|sup|kbd|br|hr)(?:\s[^<>]*)?\/?>/gi, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Agent output and review comments are rendered as Markdown. Plain
 * text comes out as it was, line breaks included. Raw HTML in it is shown as text, and
 * images as links.
 */
export function Markdown({
  text,
  className,
  links,
}: {
  text: string;
  className?: string;
  links?: Pick<Options, "components" | "rehypePlugins">;
}) {
  // A reply being revealed fades in its newest words.
  const from = useContext(RevealFrom);
  const rehypePlugins: Options["rehypePlugins"] =
    from === undefined
      ? links?.rehypePlugins
      : [
          ...(links?.rehypePlugins ?? []),
          [rehypeRevealWords, { from, className: "motion-safe:animate-word" }],
        ];
  return (
    <div className={cn("grid min-w-0 grid-cols-1 wrap-anywhere", "gap-2", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={links ? { ...components, ...links.components } : components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
