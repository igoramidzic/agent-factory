import { parseDiagram } from "@af/core/api-contract";
import { useMemo } from "react";
import { foldDiagram, foldedAtFirst } from "@/lib/diagram-fold";
import { layoutDiagram } from "@/lib/diagram-layout";

/** A diagram as a still picture of its boxes and lines, too small to use. */
export default function DiagramPicture({ content }: { content: string }) {
  const picture = useMemo(() => {
    const read = parseDiagram(content);
    if ("problems" in read) return null;
    const diagram = foldDiagram(read.diagram, foldedAtFirst(read.diagram));
    return { diagram, layout: layoutDiagram(diagram, "right") };
  }, [content]);
  if (!picture) return null;
  const { diagram, layout } = picture;
  return (
    <svg
      data-slot="diagram-picture"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="size-full p-4 [&_:is(rect,path)]:[vector-effect:non-scaling-stroke]"
    >
      {[...layout.groups].map(([id, box]) => (
        <rect
          key={id}
          {...box}
          fill="none"
          strokeDasharray="4 3"
          className="stroke-foreground/35"
        />
      ))}
      {layout.lines.map(({ path }, index) => (
        <path key={index} d={path} fill="none" className="stroke-foreground/50" />
      ))}
      {diagram.parts.map(({ id, label }) => {
        const box = layout.parts.get(id);
        return (
          box && (
            <g key={id}>
              <rect {...box} className="fill-background stroke-foreground/50" />
              <text
                x={box.x + box.width / 2}
                y={box.y + box.height / 2}
                textAnchor="middle"
                dominantBaseline="central"
                className="fill-foreground text-[14px] font-medium"
              >
                {label}
              </text>
            </g>
          )
        );
      })}
    </svg>
  );
}
