import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

const Heading: Components["h1"] = ({ node: _node, ...props }) => (
  <h4 className="font-semibold" {...props} />
);
const components: Components = {
  p: ({ node: _node, ...props }) => <p className="whitespace-pre-wrap" {...props} />,
  // An address of the app that was tested leads nowhere here.
  a: ({ node: _node, href, children }) =>
    href && /^https?:/.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-4">
        {children}
      </a>
    ) : (
      <span className="underline decoration-dotted underline-offset-4">{children}</span>
    ),
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  ul: ({ node: _node, ...props }) => (
    <ul className="grid list-disc grid-cols-[minmax(0,1fr)] gap-0.5 pl-4" {...props} />
  ),
  ol: ({ node: _node, ...props }) => (
    <ol className="grid list-decimal grid-cols-[minmax(0,1fr)] gap-0.5 pl-5" {...props} />
  ),
  blockquote: ({ node: _node, ...props }) => (
    <blockquote className="border-l-2 pl-3 text-muted-foreground" {...props} />
  ),
  // Never loaded: a model wrote its address, and it could carry what the model read elsewhere.
  img: ({ alt }) => <>{alt}</>,
  pre: ({ node: _node, ...props }) => (
    <pre
      className="max-h-80 overflow-auto bg-muted p-3 font-mono text-[0.8125rem] leading-relaxed [&>code]:bg-transparent [&>code]:p-0"
      {...props}
    />
  ),
  code: ({ node: _node, ...props }) => (
    <code {...props} className="bg-muted px-1 py-px font-mono text-[0.8125rem]" />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto">
      <table className="border-collapse [overflow-wrap:normal]" {...props} />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th className="border px-2 py-1 text-left font-medium" {...props} />
  ),
  td: ({ node: _node, ...props }) => <td className="border px-2 py-1 align-top" {...props} />,
};

/** What the agent wrote, as somebody in a chat sees it. */
export const Markdown = memo(({ text, className }: { text: string; className?: string }) => (
  <div
    className={cn(
      "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 leading-relaxed [overflow-wrap:anywhere]",
      className,
    )}
  >
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </ReactMarkdown>
  </div>
));
