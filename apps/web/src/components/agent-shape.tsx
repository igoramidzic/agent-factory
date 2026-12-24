import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  AGENT_COLOR,
  AGENT_FADE_MS,
  agentFadeDelay,
  agentShape,
  type AgentShapeName,
} from "@/lib/agents";
import { cn } from "@/lib/utils";

/** The quiet tone of a mark. Its other parts are drawn at full strength. */
const SOFT = 0.4;

const dots = (count: number, radius: number, size: number, from = 0) =>
  Array.from({ length: count }, (_, index) => {
    const angle = ((from + (index * 360) / count) * Math.PI) / 180;
    return (
      <circle
        key={index}
        cx={+(8 + radius * Math.sin(angle)).toFixed(2)}
        cy={+(8 - radius * Math.cos(angle)).toFixed(2)}
        r={size}
        opacity={index % 2 ? SOFT : undefined}
      />
    );
  });

/**
 * Small patterns built from circles, squares and bars in a 16 by 16 box, each in two tones
 * of one colour. Every one fills about the same room, so none looks slighter than the rest.
 */
const SHAPES: Record<AgentShapeName, ReactNode> = {
  // Four round leaves about a solid heart.
  clover: (
    <>
      <g opacity={SOFT}>
        <circle cx="5" cy="5" r="3.4" />
        <circle cx="11" cy="5" r="3.4" />
        <circle cx="5" cy="11" r="3.4" />
        <circle cx="11" cy="11" r="3.4" />
      </g>
      <circle cx="8" cy="8" r="2.3" />
    </>
  ),
  // Nine tiles, with one diagonal picked out.
  lattice: (
    <>
      <g opacity={SOFT}>
        <rect x="6.1" y="1" width="3.8" height="3.8" rx="1" />
        <rect x="11.2" y="1" width="3.8" height="3.8" rx="1" />
        <rect x="1" y="6.1" width="3.8" height="3.8" rx="1" />
        <rect x="11.2" y="6.1" width="3.8" height="3.8" rx="1" />
        <rect x="1" y="11.2" width="3.8" height="3.8" rx="1" />
        <rect x="6.1" y="11.2" width="3.8" height="3.8" rx="1" />
      </g>
      <rect x="1" y="1" width="3.8" height="3.8" rx="1" />
      <rect x="6.1" y="6.1" width="3.8" height="3.8" rx="1" />
      <rect x="11.2" y="11.2" width="3.8" height="3.8" rx="1" />
    </>
  ),
  // A point for each direction about a square set on its corner.
  compass: (
    <>
      <g opacity={SOFT}>
        <circle cx="8" cy="3" r="2.5" />
        <circle cx="13" cy="8" r="2.5" />
        <circle cx="8" cy="13" r="2.5" />
        <circle cx="3" cy="8" r="2.5" />
      </g>
      <rect x="5.6" y="5.6" width="4.8" height="4.8" rx="1" transform="rotate(45 8 8)" />
    </>
  ),
  // A ring about a dot.
  rings: (
    <>
      <circle
        cx="8"
        cy="8"
        r="5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.8"
        opacity={SOFT}
      />
      <circle cx="8" cy="8" r="2.3" />
    </>
  ),
  // Four tiles, checked.
  tiles: (
    <>
      <g opacity={SOFT}>
        <rect x="8.6" y="1.2" width="6.2" height="6.2" rx="1.7" />
        <rect x="1.2" y="8.6" width="6.2" height="6.2" rx="1.7" />
      </g>
      <rect x="1.2" y="1.2" width="6.2" height="6.2" rx="1.7" />
      <rect x="8.6" y="8.6" width="6.2" height="6.2" rx="1.7" />
    </>
  ),
  // Four bars of different heights.
  bars: (
    <>
      <g opacity={SOFT}>
        <rect x="1.2" y="4.5" width="2.8" height="7" rx="1.4" />
        <rect x="8.4" y="3.5" width="2.8" height="9" rx="1.4" />
      </g>
      <rect x="4.8" y="1.5" width="2.8" height="13" rx="1.4" />
      <rect x="12" y="5.5" width="2.8" height="5" rx="1.4" />
    </>
  ),
  // A disc cut in two and drawn apart, leaning.
  halves: (
    <g transform="rotate(-35 8 8)">
      <path d="M1.6 7.2A6.4 6.4 0 0 1 14.4 7.2Z" opacity={SOFT} />
      <path d="M1.6 8.8A6.4 6.4 0 0 0 14.4 8.8Z" />
    </g>
  ),
  // Six dots in a ring, every other one quiet, about a seventh.
  burst: (
    <>
      {dots(6, 5.3, 2.1)}
      <circle cx="8" cy="8" r="1.5" opacity={SOFT} />
    </>
  ),
};

/**
 * A sub-agent's mark: a small two-tone pattern, the same wherever that sub-agent is named.
 * The name always stands beside it, so it is left out of what a screen reader reads. It
 * fades out and back while its sub-agent works, in step with every other mark at work.
 */
export function AgentShape({
  ordinal,
  working = false,
  className,
}: {
  ordinal: number;
  working?: boolean;
  className?: string | undefined;
}) {
  const shape = agentShape(ordinal);
  const mark = useRef<SVGSVGElement>(null);
  // Marks start at different moments. Each joins the fade where the others are in it.
  useLayoutEffect(() => {
    if (working && mark.current)
      mark.current.style.animationDelay = `${agentFadeDelay(performance.now())}ms`;
  }, [working]);
  return (
    <svg
      ref={mark}
      aria-hidden="true"
      data-slot="agent-shape"
      data-shape={shape}
      viewBox="0 0 16 16"
      fill="currentColor"
      className={cn(
        "size-4 shrink-0",
        AGENT_COLOR,
        working && "motion-safe:animate-ebb",
        className,
      )}
      style={working ? { animationDuration: `${AGENT_FADE_MS}ms` } : undefined}
    >
      {SHAPES[shape]}
    </svg>
  );
}
