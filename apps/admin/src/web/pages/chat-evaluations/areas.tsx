import {
  ActivityIcon,
  CheckIcon,
  CircleHelpIcon,
  MinusIcon,
  WavesIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type {
  ChatEvaluationDetail,
  ChatRow,
  ChatSetup,
  WatchedChatEvaluation,
  ChatTool,
} from "@af/admin-api";
import { Section } from "@/components/page";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { areaWord, toolsWord } from "@/lib/chat-evaluations";
import { grouped } from "@/lib/evaluations";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import type { Tone, Word } from "@/lib/words";

export const useEvaluation = (id: string) =>
  useApi<WatchedChatEvaluation>(
    `/chat-evaluations/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : 6 * LIVE_MS), keep: false },
  );

/** What the areas are called. */
export function useAreaName() {
  const { data, isPending } = useApi<ChatSetup>("/chat-evaluations/setup");
  const nameOf = (area: string) => data?.areas.find(({ id }) => id === area)?.name ?? "Test chats";
  return { nameOf, isPending };
}

export const CARDS = "grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-3";

/**
 * How each state fills what it marks. What needs a look is solid, what is right or goes on is tinted,
 * and what has no result yet is empty, so that they differ without their colors too.
 */
const FILLS: Record<Tone, string> = {
  good: "bg-positive/15 text-positive",
  bad: "bg-negative text-background",
  warn: "bg-warning text-background",
  busy: "bg-info/15 text-info",
  quiet: "text-muted-foreground",
};
const EDGES: Record<Tone, string> = {
  good: "border-foreground/10",
  bad: "border-negative",
  warn: "border-warning",
  busy: "border-info",
  quiet: "border-dashed border-foreground/25",
};

/** Something with a page of its own. All of it leads there. How it is doing is the band on top. */
export const Card = ({
  to,
  title,
  word: { icon: Icon, label, tone },
  children,
}: {
  to: string;
  title: string;
  word: Word;
  children?: ReactNode;
}) => (
  <li
    className={cn(
      "relative flex flex-col border bg-card pb-4 hover:ring-1 hover:ring-foreground/40",
      EDGES[tone],
    )}
  >
    <h3 className="px-4 pt-4 font-medium [overflow-wrap:anywhere]">
      <Link
        to={to}
        className="outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        {title}
      </Link>
    </h3>
    {/* Read after the title, which says what it is about. */}
    <p
      className={cn(
        "order-first flex items-start gap-2 px-4 py-2 font-medium",
        FILLS[tone],
        tone === "quiet" && "border-b border-dashed border-foreground/25",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "busy" && "animate-breathe motion-reduce:animate-none",
        )}
      />
      <span className="min-w-0">{label}</span>
    </p>
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 px-4 pt-2 empty:hidden">{children}</div>
  </li>
);

/** What the evaluation is about, a card for each part, with a square for each test chat. */
export function Areas({ evaluation }: { evaluation: Json<ChatEvaluationDetail> }) {
  const { id, rows, tools, short } = evaluation;
  const { nameOf, isPending } = useAreaName();
  if (isPending) return null;
  return (
    <Section title="What is tested" description="Open one to see each of its test chats.">
      <ul className={CARDS}>
        {[...grouped(rows, ({ area }) => area)].map(([area, some]) => (
          <AreaCard key={area} to={to.chatArea(id, area)} title={nameOf(area)} rows={some} />
        ))}
        {short && <ToolsCard to={to.chatArea(id, "tools")} tools={tools} />}
      </ul>
    </Section>
  );
}

const AreaCard = ({ to, title, rows }: { to: string; title: string; rows: ChatRow[] }) => (
  <Card to={to} title={title} word={areaWord(rows)}>
    <span aria-hidden="true" className="flex flex-wrap gap-1">
      {rows.map((row) => (
        <Square key={row.id} row={row} />
      ))}
    </span>
  </Card>
);

const SQUARES: Record<ChatRow["state"], { icon?: LucideIcon; look: string }> = {
  works: { icon: CheckIcon, look: FILLS.good },
  broken: { icon: XIcon, look: FILLS.bad },
  unsteady: { icon: WavesIcon, look: FILLS.warn },
  unknown: { icon: CircleHelpIcon, look: FILLS.warn },
  open: { look: "border border-dashed border-foreground/25" },
  skipped: { icon: MinusIcon, look: "text-muted-foreground ring-1 ring-foreground/15 ring-inset" },
};

/** One test chat. The words above say the same. */
function Square({ row }: { row: ChatRow }) {
  const running = row.state === "open" && row.tries.some(({ status }) => status === "running");
  const { icon: Icon, look } = running
    ? {
        icon: ActivityIcon,
        look: cn(
          FILLS.busy,
          "animate-breathe ring-1 ring-info ring-inset motion-reduce:animate-none",
        ),
      }
    : SQUARES[row.state];
  return (
    <span className={cn("grid size-6 place-items-center", look)}>
      {Icon && <Icon className="size-4" strokeWidth={2.5} />}
    </span>
  );
}

function ToolsCard({ to, tools }: { to: string; tools: ChatTool[] }) {
  const mine = tools.filter(({ state }) => state !== "left");
  if (!mine.length) return null;
  return <Card to={to} title="Tools" word={toolsWord(mine)} />;
}
