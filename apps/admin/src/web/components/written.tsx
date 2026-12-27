import { Fragment } from "react";
import { cn } from "@/lib/utils";

/** Behind the parts of names and paths. A line or a port stays with what it belongs to. */
const BREAKS = /(?<=[./_])(?=[^./_])|(?<=:)(?=[^\d:/])/;
/** The end of a place in the code, such as `Order.java:120`. Where it fits a line, it stays whole. */
const FILE = /(?:^…\/)?[^./_]+\.\w+:\d+$/;

/**
 * A name or a path as the code has it. One that is too long for its line goes on behind a part of
 * it, and not in the middle of a word. Whoever copies it gets no more than what is written there.
 */
export function Written({ children, className }: { children: string; className?: string }) {
  const file = children.search(FILE);
  return (
    <span className={cn("font-mono text-[0.8125rem] [overflow-wrap:anywhere]", className)}>
      <Parts>{file < 0 ? children : children.slice(0, file)}</Parts>
      {file >= 0 && (
        <span className="inline-block max-w-full">
          <Parts>{children.slice(file)}</Parts>
        </span>
      )}
    </span>
  );
}

export const Parts = ({ children }: { children: string }) =>
  children.split(BREAKS).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
