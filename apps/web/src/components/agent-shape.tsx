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
 * Small patterns built from simple forms in a 16 by 16 box, each in two tones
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
  // Four pointed leaves that meet in the middle, every other one quiet.
  petals: (
    <>
      {[0, 90, 180, 270].map((turn) => (
        <path
          key={turn}
          d="M7.6 7.6C3.4 7.6 1.2 5.4 1.2 1.2C5.4 1.2 7.6 3.4 7.6 7.6Z"
          transform={`rotate(${turn} 8 8)`}
          opacity={turn % 180 ? SOFT : undefined}
        />
      ))}
    </>
  ),
  // Two triangles point to point, with a dot on either side.
  hourglass: (
    <>
      <g opacity={SOFT}>
        <circle cx="3" cy="8" r="2" />
        <circle cx="13" cy="8" r="2" />
      </g>
      <path d="M2.4 1.4H13.6L8 8Z" />
      <path d="M2.4 14.6H13.6L8 8Z" />
    </>
  ),
  // A moon with a smaller disc in its bite.
  crescent: (
    <>
      <path d="M8.31 1.41A6.6 6.6 0 1 0 14.59 7.69A4.6 4.6 0 1 1 8.31 1.41Z" />
      <circle cx="11.2" cy="4.8" r="3.3" opacity={SOFT} />
    </>
  ),
  // Two arrowheads, one over the other.
  chevrons: (
    <g
      fill="none"
      stroke="currentColor"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.6 7.6L8 2.8L13.4 7.6" />
      <path d="M2.6 13.2L8 8.4L13.4 13.2" opacity={SOFT} />
    </g>
  ),
  // A plus, with a dot in each corner.
  cross: (
    <>
      <g opacity={SOFT}>
        <circle cx="3" cy="3" r="2" />
        <circle cx="13" cy="3" r="2" />
        <circle cx="3" cy="13" r="2" />
        <circle cx="13" cy="13" r="2" />
      </g>
      <path d="M6.5 1.2H9.5V6.5H14.8V9.5H9.5V14.8H6.5V9.5H1.2V6.5H6.5Z" />
    </>
  ),
  // One triangle on top of two.
  pyramid: (
    <>
      <path d="M8 1.2L11.6 7.4H4.4Z" />
      <g opacity={SOFT}>
        <path d="M4.2 8.4L7.8 14.6H0.6Z" />
        <path d="M11.8 8.4L15.4 14.6H8.2Z" />
      </g>
    </>
  ),
  // A box seen from its corner, lit from above.
  cube: (
    <>
      <path d="M8 0.9L13.6 4.1L8 7.3L2.4 4.1Z" />
      <g opacity={SOFT}>
        <path d="M1.8 5.3L7.4 8.5V15L1.8 11.8Z" />
        <path d="M14.2 5.3L8.6 8.5V15L14.2 11.8Z" />
      </g>
    </>
  ),
  // Bands that spread from one corner.
  fan: (
    <>
      <path d="M1.6 10.6A3.8 3.8 0 0 1 5.4 14.4H1.6Z" />
      <g fill="none" stroke="currentColor" strokeWidth="2.6">
        <path d="M1.6 7A7.4 7.4 0 0 1 9 14.4" opacity={SOFT} />
        <path d="M1.6 2.9A11.5 11.5 0 0 1 13.1 14.4" />
      </g>
    </>
  ),
};

/**
 * A sub-agent's mark: a small two-tone pattern, the same wherever that sub-agent is named.
 * The name always stands beside it, so it is left out of what a screen reader reads. It
 * fades out and back while its sub-agent works, in step with every other mark at work.
 */
export function AgentShape({
  chatId,
  ordinal,
  working = false,
  className,
}: {
  /** The chat that started the sub-agent. */
  chatId: string;
  ordinal: number;
  working?: boolean;
  className?: string | undefined;
}) {
  const shape = agentShape(chatId, ordinal);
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
