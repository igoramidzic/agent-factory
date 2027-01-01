import { BotIcon, ScaleIcon, UserIcon, type LucideIcon } from "lucide-react";
import { Model } from "@/components/chat-bits";
import { CostOf } from "@/components/evaluations/cost";
import { Panel } from "@/components/page";
import {
  doingOf,
  spanOf,
  stretchesOf,
  type Role,
  type Stretch,
} from "@/lib/chat-evaluations/doing";
import type { Rated } from "@/lib/chat-evaluations/rated";
import { costParts } from "@/lib/chat-evaluations/use";
import { formatDuration, formatRunning } from "@/lib/format";
import { useNow } from "@/lib/now";
import { cn } from "@/lib/utils";
import type { Trial } from "./trial-parts";

export const ROLES: Record<Role, { name: string; icon: LucideIcon }> = {
  person: { name: "The person", icon: UserIcon },
  agent: { name: "The agent", icon: BotIcon },
  judge: { name: "The judge", icon: ScaleIcon },
};

const LOOKS: Record<Stretch["look"], { label: string; className: string }> = {
  model: { label: "A model writes", className: "bg-chart-1" },
  tool: { label: "A tool runs", className: "bg-chart-3" },
  bad: { label: "Failed, or does not hold", className: "z-1 min-w-1 bg-negative" },
};

/** Who takes part, with which model, what each does right now, and when each was busy. */
export function Cast({
  trial,
  rated,
  onGo,
}: {
  trial: Trial;
  rated: Rated[];
  /** Shows a moment in the chat. */
  onGo: (id: string) => void;
}) {
  const { evaluation, moments, status, tokens, told } = trial;
  const runs = status === "running";
  const now = useNow(runs ? 1000 : 60_000);
  const span = told ? spanOf(moments, now) : null;
  const parts = costParts(evaluation, tokens);
  const models: Record<Role, string | null> = {
    person: evaluation.person,
    agent: evaluation.model,
    judge: evaluation.judge,
  };
  // In a chat whose grade is known, only the judge is a model of this evaluation.
  const roles = (["person", "agent", "judge"] as const).filter((role) => models[role]);
  const looks = span
    ? new Set(roles.flatMap((role) => stretchesOf(moments, role).map(({ look }) => look)))
    : new Set<Stretch["look"]>();
  return (
    <Panel>
      <ul aria-label="Who takes part" className="divide-y">
        {roles.map((role) => {
          const { name, icon: Icon } = ROLES[role];
          const { text, busy, since } = doingOf(role, trial, rated);
          const cost = parts.find(
            ({ label }) => label === name.slice(4, 5).toUpperCase() + name.slice(5),
          );
          return (
            <li
              key={role}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[15rem_minmax(0,1fr)_4rem]"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    "grid size-8 shrink-0 place-items-center border",
                    busy ? "border-foreground bg-foreground text-background" : "bg-muted/50",
                  )}
                >
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <span className="grid min-w-0">
                  <span className="font-medium">{name}</span>
                  <span className="truncate text-muted-foreground">
                    <Model model={models[role]} />
                  </span>
                </span>
              </div>
              <div className="grid min-w-0 gap-1.5 max-md:order-last max-md:col-span-2">
                <p className="flex min-w-0 items-center gap-1.5">
                  {busy && <Pulse />}
                  <span className={cn("truncate", !busy && "text-muted-foreground")}>{text}</span>
                  {busy && since && (
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatRunning(Math.max(0, now - since))}
                    </span>
                  )}
                </p>
                {span && (
                  <Lane stretches={stretchesOf(moments, role)} span={span} now={now} onGo={onGo} />
                )}
              </div>
              <div className="text-right">
                {cost && cost.tokens.input + cost.tokens.output > 0 && <CostOf parts={[cost]} />}
              </div>
            </li>
          );
        })}
      </ul>
      {span && (
        <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 border-t px-4 py-2 text-muted-foreground">
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {(Object.keys(LOOKS) as Stretch["look"][])
              .filter((look) => looks.has(look))
              .map((look) => (
                <li key={look} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={cn(LOOKS[look].className, "size-2.5")} />
                  {LOOKS[look].label}
                </li>
              ))}
          </ul>
          <span className="tabular-nums">
            {formatDuration(span.to - span.from)} {runs ? "so far" : "in all"}
          </span>
        </div>
      )}
    </Panel>
  );
}

/** Something goes on right now. The words beside it say what. */
export const Pulse = ({ className }: { className?: string }) => (
  <span
    aria-hidden="true"
    className={cn(
      "size-2 shrink-0 animate-breathe rounded-full bg-info motion-reduce:animate-none",
      className,
    )}
  />
);

/**
 * When somebody was busy, on the time that all share. It is a shortcut for the mouse: all of it stands
 * in the chat as well, where the keyboard and a screen reader find it.
 */
function Lane({
  stretches,
  span: { from, to },
  now,
  onGo,
}: {
  stretches: Stretch[];
  span: { from: number; to: number };
  now: number;
  onGo: (id: string) => void;
}) {
  const share = (time: number) => (100 * (time - from)) / (to - from);
  return (
    <div aria-hidden="true" className="relative h-3 overflow-hidden bg-foreground/5">
      {stretches.map(({ id, from: start, to: end, look }) => (
        <span
          key={id}
          title={`${LOOKS[look].label}, ${formatDuration((end ?? now) - start)}`}
          onClick={() => onGo(id)}
          className={cn(
            "absolute inset-y-0 min-w-0.5 cursor-pointer hover:opacity-70",
            LOOKS[look].className,
            end === null && "animate-breathe motion-reduce:animate-none",
          )}
          style={{
            left: `${share(start)}%`,
            width: `${Math.max(0, share(end ?? now) - share(start))}%`,
          }}
        />
      ))}
    </div>
  );
}
