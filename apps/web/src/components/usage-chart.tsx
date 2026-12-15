import type { RunnerSampleDto } from "@af/core/api-contract";
import { useMemo, useRef, useState, type PointerEvent } from "react";
import { formatClock, formatMemory } from "@/lib/format";

/** A moment worth a line across the chart, such as a step starting. */
export interface ChartMark {
  at: string;
  label: string;
}

const W = 720;
const H = 200;
const PAD = { top: 8, right: 8, bottom: 20, left: 34 };
const HIGH = 90;

const CPU = "var(--chart-1)";
const MEM = "var(--chart-2)";

/**
 * CPU and memory, each as a share of what the container has, over its life. Above
 * 90 % is shaded: that is where the Containers page turns a meter red.
 */
export function UsageChart({
  samples,
  memLimitMb,
  marks,
  from,
  to,
}: {
  samples: readonly RunnerSampleDto[];
  memLimitMb: number | null;
  marks: readonly ChartMark[];
  from: number;
  to: number;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const span = Math.max(1, to - from);
  const x = (t: number) => PAD.left + ((t - from) / span) * (W - PAD.left - PAD.right);
  const y = (percent: number) =>
    PAD.top + (1 - Math.min(100, Math.max(0, percent)) / 100) * (H - PAD.top - PAD.bottom);

  const points = useMemo(
    () =>
      samples.map((sample) => ({
        t: new Date(sample.at).getTime(),
        cpu: sample.cpuPercent,
        mem: sample.memUsedMb,
        memPercent:
          sample.memUsedMb !== null && memLimitMb ? (100 * sample.memUsedMb) / memLimitMb : null,
      })),
    [samples, memLimitMb],
  );

  // A gap in the reports (a lost runner, a restart) breaks the line instead of bridging it.
  const path = (pick: (p: (typeof points)[number]) => number | null) => {
    let d = "";
    let previous: number | null = null;
    for (const point of points) {
      const value = pick(point);
      if (value === null) {
        previous = null;
        continue;
      }
      const gap = previous !== null && point.t - previous > 30_000;
      d += `${d === "" || previous === null || gap ? "M" : "L"}${x(point.t).toFixed(1)},${y(value).toFixed(1)}`;
      previous = point.t;
    }
    return d;
  };

  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || points.length === 0) return;
    const t =
      from +
      ((((event.clientX - box.left) / box.width) * W - PAD.left) / (W - PAD.left - PAD.right)) *
        span;
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i]!.t - t) < Math.abs(points[best]!.t - t)) best = i;
    }
    setHover(best);
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => from + f * span);
  const shown = hover === null ? null : points[hover];
  // The step in progress at that moment: the last mark before it.
  const during = shown
    ? marks.filter((mark) => new Date(mark.at).getTime() <= shown.t).at(-1)?.label
    : undefined;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Legend color={CPU} label="CPU" />
        <Legend color={MEM} label={memLimitMb ? "Memory (of its limit)" : "Memory"} />
        {shown && (
          <span className="ml-auto font-mono tabular-nums">
            {formatClock(new Date(shown.t).toISOString())} · CPU{" "}
            {shown.cpu === null ? "–" : `${Math.round(shown.cpu)}%`} · memory{" "}
            {shown.mem === null ? "–" : formatMemory(shown.mem)}
            {during && <span className="font-sans"> · {during}</span>}
          </span>
        )}
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label="CPU and memory over time"
        onPointerMove={move}
        onPointerLeave={() => setHover(null)}
      >
        <rect
          x={PAD.left}
          y={y(100)}
          width={W - PAD.left - PAD.right}
          height={y(HIGH) - y(100)}
          fill="var(--negative)"
          opacity={0.08}
        />
        {[0, 50, 100].map((p) => (
          <g key={p}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(p)}
              y2={y(p)}
              stroke="var(--border)"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 4}
              y={y(p)}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-muted-foreground font-mono text-[10px]"
            >
              {p}%
            </text>
          </g>
        ))}
        {ticks.map((t, i) => (
          <text
            key={t}
            x={x(t)}
            y={H - 4}
            textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
            className="fill-muted-foreground font-mono text-[10px]"
          >
            {formatClock(new Date(t).toISOString())}
          </text>
        ))}
        {marks.map((mark) => {
          const mx = x(new Date(mark.at).getTime());
          if (mx < PAD.left || mx > W - PAD.right) return null;
          return (
            <g key={`${mark.at}-${mark.label}`}>
              <line
                x1={mx}
                x2={mx}
                y1={PAD.top}
                y2={H - PAD.bottom}
                stroke="var(--muted-foreground)"
                strokeDasharray="2 3"
                strokeWidth={1}
              />
              <title>{mark.label}</title>
            </g>
          );
        })}
        <path d={path((p) => p.memPercent)} fill="none" stroke={MEM} strokeWidth={1.5} />
        <path d={path((p) => p.cpu)} fill="none" stroke={CPU} strokeWidth={1.5} />
        {shown && (
          <line
            x1={x(shown.t)}
            x2={x(shown.t)}
            y1={PAD.top}
            y2={H - PAD.bottom}
            stroke="var(--foreground)"
            strokeWidth={1}
          />
        )}
      </svg>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="inline-block h-0.5 w-3" style={{ background: color }} />
      {label}
    </span>
  );
}
