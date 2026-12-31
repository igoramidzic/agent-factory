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
import { State } from "@/components/state";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { areaWord, toolsWord } from "@/lib/chat-evaluations";
import { grouped } from "@/lib/evaluations";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import type { Word } from "@/lib/words";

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

/** Something with a page of its own. All of it leads there. */
export const Card = ({
  to,
  title,
  children,
}: {
  to: string;
  title: string;
  children: ReactNode;
}) => (
  <li className="relative grid grid-cols-[minmax(0,1fr)] content-start gap-2 bg-card p-4 ring-1 ring-foreground/10 hover:ring-foreground/30">
    <h3 className="font-medium [overflow-wrap:anywhere]">
      <Link
        to={to}
        className="outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        {title}
      </Link>
    </h3>
    {children}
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

/** It can be longer than a line. */
const Sum = ({ word }: { word: Word }) => <State word={word}>{word.label}</State>;

const AreaCard = ({ to, title, rows }: { to: string; title: string; rows: ChatRow[] }) => (
  <Card to={to} title={title}>
    <Sum word={areaWord(rows)} />
    <span aria-hidden="true" className="flex flex-wrap gap-1 pt-1">
      {rows.map((row) => (
        <Square key={row.id} row={row} />
      ))}
    </span>
  </Card>
);

/** What needs a look is filled, so that it stands out without its color. */
const SQUARES: Record<ChatRow["state"], { icon?: LucideIcon; look: string }> = {
  works: { icon: CheckIcon, look: "text-positive ring-1 ring-foreground/15 ring-inset" },
  broken: { icon: XIcon, look: "bg-negative text-background" },
  unsteady: { icon: WavesIcon, look: "bg-warning text-background" },
  unknown: { icon: CircleHelpIcon, look: "bg-warning text-background" },
  open: { look: "border border-dashed border-foreground/25" },
  skipped: { icon: MinusIcon, look: "text-muted-foreground ring-1 ring-foreground/15 ring-inset" },
};

/** One test chat. The words above say the same. */
function Square({ row }: { row: ChatRow }) {
  const running = row.state === "open" && row.tries.some(({ status }) => status === "running");
  const { icon: Icon, look } = running
    ? {
        icon: ActivityIcon,
        look: "animate-breathe text-info ring-1 ring-info ring-inset motion-reduce:animate-none",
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
  return (
    <Card to={to} title="Tools">
      <Sum word={toolsWord(mine)} />
    </Card>
  );
}
