import { Markdown } from "./markdown";
import { sourceLinks, SourceTargets } from "./source-links";
import type { FileCitation } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { AgentFactoryClient } from "@af/client/browser";
import { Button } from "./ui/button";
import { ActivityLine, Steps } from "./work-rows";

export type Source = {
  seq: number;
  index: number;
  label: string;
  path: string;
  passage?: number;
  ranges: { start: number; end: number }[];
};

export const OpenSource = createContext<((source: Source) => void) | null>(null);

export function CitedAnswer({
  text,
  seq,
  citations,
}: {
  text: string;
  seq: number;
  citations: FileCitation[];
}) {
  const open = useContext(OpenSource);
  if (!open || !citations.length)
    return <Markdown text={text} className="text-[0.9375rem]/relaxed" />;
  const files = sourceFiles(seq, citations);
  // Older replies repeated validated citations in parentheses after each claim.
  function verified(ref: string) {
    const match = /^`(.+):(\d+)(?:-(\d+))?`$/.exec(ref);
    if (!match) return false;
    const start = Number(match[2]),
      end = Number(match[3] ?? match[2]);
    return files.some(
      (file) =>
        file.path === match[1] &&
        file.ranges.some((range) => range.start <= start && start <= end && end <= range.end),
    );
  }
  const footer = "\n\nFiles inspected\n";
  const index = text.lastIndexOf(footer);
  if (
    index >= 0 &&
    text
      .slice(index + footer.length)
      .split("\n")
      .every((line) => line.startsWith("- ") && verified(line.slice(2)))
  )
    text = text.slice(0, index);
  let fence: string | undefined;
  const prose = text
    .split("\n")
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = undefined;
        return line;
      }
      if (fence) return line;
      return line.replace(/ \((`[^`]+`(?:, *`[^`]+`)*)\)/g, (all, list: string) =>
        list.split(/, */).every(verified) ? "" : all,
      );
    })
    .join("\n");
  return (
    <SourceTargets value={{ files, open }}>
      <Markdown text={prose} className="text-[0.9375rem]/relaxed" links={sourceLinks(files)} />
    </SourceTargets>
  );
}

function sourceFiles(seq: number, citations: FileCitation[]) {
  const groups = new Map<string, Source>();
  for (const [index, c] of citations.entries()) {
    const key = JSON.stringify([c.repository, c.path, c.sha, c.draftRevision]);
    let file = groups.get(key);
    if (!file) {
      const label = [c.repository, c.draftRevision && "Draft", c.path].filter(Boolean).join(" · ");
      file = {
        seq,
        index,
        label,
        path: c.repository ? c.repository + "//" + c.path : c.path,
        ranges: [],
      };
      groups.set(key, file);
    }
    file.ranges.push({ start: c.startLine, end: c.endLine });
  }
  const files = [...groups.values()];
  for (const file of files) file.ranges = mergeRanges(file.ranges);
  return files;
}

export function AnswerSources({ seq, citations }: { seq: number; citations: FileCitation[] }) {
  const open = useContext(OpenSource);
  if (!open || !citations.length) return null;
  const files = sourceFiles(seq, citations);
  return (
    <div className="py-1.5">
      <ActivityLine label={files.length === 1 ? "1 source" : files.length + " sources"} boxed>
        <Steps label="Sources">
          {files.map((file) => (
            <li key={file.index} className="min-w-0">
              <button
                type="button"
                onClick={() => open(file)}
                className="w-full cursor-pointer px-3 py-2 text-left text-sm wrap-anywhere text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              >
                {file.label}
              </button>
            </li>
          ))}
        </Steps>
      </ActivityLine>
    </div>
  );
}

function mergeRanges(ranges: Source["ranges"]) {
  const merged: Source["ranges"] = [];
  for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

function passages(lines: string[], merged: Source["ranges"], current: number) {
  // One text node per gap, even for large files.
  const parts = [];
  let cursor = 0;
  function text(start: number, end: number) {
    const block = lines.slice(start, end).join("\n");
    return !block || block.endsWith("\n") ? block + " " : block;
  }
  for (const [index, { start, end }] of merged.entries()) {
    if (start > cursor + 1) parts.push(<span key={cursor}>{text(cursor, start - 1)}</span>);
    parts.push(
      <mark
        key={start - 1}
        aria-current={index === current ? "true" : undefined}
        className="block border-l-2 border-amber-500 bg-amber-400/15 pl-3 text-foreground aria-current:bg-amber-400/30"
      >
        {text(start - 1, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < lines.length) parts.push(<span key={cursor}>{text(cursor, lines.length)}</span>);
  return { parts, count: merged.length };
}

export function SourcePreview({
  id,
  source,
  client,
}: {
  id: string;
  source: Source;
  client: AgentFactoryClient;
}) {
  const result = useQuery({
    queryKey: ["task-source", id, source.seq, source.index],
    queryFn: () => client.taskSource(id, source.seq, source.index),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (result.isError)
    return (
      <div role="alert" className="space-y-2 p-4">
        <p>This source is unavailable.</p>
        <Button size="sm" variant="outline" onClick={() => void result.refetch()}>
          Retry
        </Button>
      </div>
    );
  if (!result.data)
    return (
      <p role="status" className="p-4 text-muted-foreground">
        Loading source…
      </p>
    );
  return <SourceText lines={result.data.lines} source={source} />;
}

function SourceText({ lines, source }: { lines: string[]; source: Source }) {
  const pane = useRef<HTMLPreElement>(null);
  const [selection, setSelection] = useState<{ source: Source; index: number }>();
  const current = selection?.source === source ? selection.index : (source.passage ?? 0);
  const setCurrent = (index: number) => setSelection({ source, index });
  const { parts, count } = passages(lines, source.ranges, current);
  useLayoutEffect(() => {
    const el = pane.current;
    const mark = el?.querySelectorAll("mark")[current];
    if (el && mark)
      el.scrollTop = mark.offsetTop - Math.max(0, (el.clientHeight - mark.offsetHeight) / 2);
  }, [current, source, lines]);
  return (
    <div className="flex h-full flex-col">
      {count > 1 && (
        <div className="flex items-center justify-end gap-1 border-b px-2 py-1 text-muted-foreground">
          <span aria-live="polite">
            Passage {current + 1} of {count}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous passage"
            onClick={() => setCurrent((current + count - 1) % count)}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next passage"
            onClick={() => setCurrent((current + 1) % count)}
          >
            <ArrowDownIcon />
          </Button>
        </div>
      )}
      <pre
        ref={pane}
        tabIndex={0}
        aria-label={source.label}
        className="panel-scroll relative min-h-0 flex-1 overflow-auto pt-3 pr-3 pb-[30vh] font-mono text-xs/5 wrap-anywhere whitespace-pre-wrap focus-visible:ring-1 focus-visible:ring-inset [&>span]:block [&>span]:pl-3.5"
      >
        {parts}
      </pre>
    </div>
  );
}
