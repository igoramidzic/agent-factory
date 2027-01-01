import type { ChatEvaluationRow } from "@af/admin-api";
import { Panel } from "@/components/page";
import type { Json } from "@/lib/api";
import { LONG_PARTLY, LONG_PASS, markOf, MARKS, type Mark } from "@/lib/chat-evaluations/marks";
import { cn } from "@/lib/utils";

type Row = Pick<Json<ChatEvaluationRow>, "state" | "tries" | "short" | "long">;

const FILLS: Record<Mark, string> = {
  pass: "bg-positive",
  partly: "bg-warning",
  fail: "bg-negative",
};

const Box = ({ mark, large }: { mark: Mark; large?: boolean }) => (
  <span
    className={cn(
      "inline-block shrink-0 text-center font-semibold whitespace-nowrap text-background",
      large ? "min-w-28 px-4 py-2 text-xl" : "min-w-14 px-2 py-0.5",
      FILLS[mark],
    )}
  >
    {MARKS[mark].label}
  </span>
);

/** Whether an evaluation went well, in a list of them. */
export function MarkBox({ evaluation }: { evaluation: Row }) {
  const marked = markOf(evaluation);
  return marked ? <Box mark={marked.mark} /> : <span className="text-muted-foreground">–</span>;
}

/** The same on its own page, with why and what it takes to pass. */
export function MarkPanel({ evaluation }: { evaluation: Row }) {
  const marked = markOf(evaluation);
  if (!marked) return null;
  const { short, long } = evaluation;
  const needs = [
    ...(short ? ["every short chat has to work each time"] : []),
    ...(long ? [`${LONG_PASS}% of the long chats have to be done right`] : []),
  ].join(" and ");
  return (
    <Panel className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4 md:px-6">
      <Box mark={marked.mark} large />
      <div className="grid min-w-60 flex-1 gap-0.5">
        <p className="font-medium">{marked.why}</p>
        <p className="max-w-3xl text-muted-foreground">
          To pass, {needs}.{long && ` Below ${LONG_PARTLY}% of them it fails.`}
        </p>
      </div>
    </Panel>
  );
}
