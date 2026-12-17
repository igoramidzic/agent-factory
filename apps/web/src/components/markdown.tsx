import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** Sized for the activity: small text, tight spacing, code in the mono face. */
const components: Components = {
  p: ({ node: _node, ...props }) => <p className="whitespace-pre-wrap" {...props} />,
  a: ({ node: _node, ...props }) => (
    <a {...props} target="_blank" rel="noreferrer" className="underline underline-offset-4" />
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
      className="max-h-72 overflow-auto bg-muted p-2.5 font-mono text-[0.6875rem] leading-relaxed [&>code]:bg-transparent [&>code]:p-0"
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

const compactHeading: Components["h1"] = ({ children }) => (
  <p className="font-medium">{children}</p>
);
const compactComponents: Components = {
  ...components,
  h1: compactHeading,
  h2: compactHeading,
  h3: compactHeading,
  h4: compactHeading,
  h5: compactHeading,
  h6: compactHeading,
};

/**
 * Agent output and review comments are rendered as Markdown. Plain
 * text comes out as it was, line breaks included. Raw HTML in it is shown as text, and
 * images as links.
 */
export function Markdown({
  text,
  className,
  compact,
}: {
  text: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 wrap-anywhere",
        compact ? "gap-1" : "gap-2",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={compact ? compactComponents : components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
