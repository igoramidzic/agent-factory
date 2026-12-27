import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** A command to run elsewhere, with a button that copies it. */
export function CommandLine({ children, label }: { children: string; label: string }) {
  return (
    <div className="flex w-full max-w-2xl items-start gap-2 border bg-muted/50 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 py-1 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
        {children}
      </code>
      <CopyButton text={children} label={label} />
    </div>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  // Over plain http from another machine, a browser does not let a page copy.
  if (!("clipboard" in navigator)) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      {copied ? <CheckIcon className="text-positive" /> : <CopyIcon />}
    </Button>
  );
}
