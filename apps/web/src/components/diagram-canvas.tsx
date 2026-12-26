import type { Diagram, DiagramPart, PartKind } from "@af/core/api-contract";
import {
  Handle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  ViewportPortal,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
  AppWindowIcon,
  ArchiveIcon,
  BoxIcon,
  CogIcon,
  DatabaseIcon,
  GlobeIcon,
  LayersIcon,
  MaximizeIcon,
  ServerIcon,
  UserIcon,
  ZapIcon,
  ZoomInIcon,
  ZoomOutIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Button } from "@/components/ui/button";
import { bounds, fitting, layoutDiagram, type Box, type Line } from "@/lib/diagram-layout";
import { cn, reducedMotion } from "@/lib/utils";

export const KINDS: Record<PartKind, { icon: LucideIcon; label: string }> = {
  person: { icon: UserIcon, label: "Person" },
  client: { icon: AppWindowIcon, label: "Client" },
  service: { icon: ServerIcon, label: "Service" },
  module: { icon: BoxIcon, label: "Module" },
  database: { icon: DatabaseIcon, label: "Database" },
  storage: { icon: ArchiveIcon, label: "Storage" },
  cache: { icon: ZapIcon, label: "Cache" },
  queue: { icon: LayersIcon, label: "Queue" },
  job: { icon: CogIcon, label: "Job" },
  external: { icon: GlobeIcon, label: "External system" },
};

/** What stands out while a step is played or a part is selected. */
export interface Focus {
  /** The parts it is about. */
  on: ReadonlySet<string>;
  /** The parts and lines that stay as they are. The others step back. */
  parts: ReadonlySet<string>;
  lines: ReadonlySet<number>;
  /** The line something travels along, and whether it comes back the other way. */
  travel?: { line: number; back: boolean };
}

type PartNode = Node<{ part: DiagramPart; on: boolean; dim: boolean; down: boolean }, "part">;
// React Flow has a look of its own for a node called "group".
type AreaNode = Node<Record<string, never>, "area">;
type LinkEdge = Edge<
  { line: Line; label?: string | undefined; async: boolean; on: boolean; dim: boolean },
  "link"
>;

/** React Flow asks for a handle at each end of an edge. The lines here have ports of their own. */
function Ends({ down }: { down: boolean }) {
  return (
    <>
      <Handle
        type="target"
        position={down ? Position.Top : Position.Left}
        isConnectable={false}
        className="invisible"
      />
      <Handle
        type="source"
        position={down ? Position.Bottom : Position.Right}
        isConnectable={false}
        className="invisible"
      />
    </>
  );
}

function Part({ data: { part, on, dim, down } }: NodeProps<PartNode>) {
  const { icon: Icon, label } = KINDS[part.kind];
  return (
    <>
      <button
        type="button"
        title={part.note}
        aria-pressed={on}
        className={cn(
          "flex size-full cursor-pointer items-center gap-[8px] border border-foreground/50 bg-background px-[10px] text-left text-[14px]/[18px] font-medium outline-none transition-[background-color,color,opacity] duration-200 hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring",
          on && "border-primary bg-primary text-primary-foreground",
          dim && "opacity-35 hover:opacity-100 focus-visible:opacity-100",
        )}
      >
        <Icon aria-hidden="true" className="size-[16px] shrink-0" />
        <span className="line-clamp-2 min-w-0 wrap-break-word">{part.label}</span>
        <span className="sr-only">, {label}</span>
      </button>
      <Ends down={down} />
    </>
  );
}

const Area = () => <div className="size-full border border-dashed border-foreground/35" />;

function Link({ data }: EdgeProps<LinkEdge>) {
  const { line, label, async, on, dim } = data!;
  return (
    <g
      className={cn(
        "text-foreground/50 transition-[color,opacity] duration-200",
        on && "text-foreground",
        dim && "opacity-25",
      )}
    >
      <path
        d={line.path}
        fill="none"
        stroke="currentColor"
        strokeWidth={on ? 2 : 1}
        strokeDasharray={async ? "5 4" : undefined}
      />
      <path
        d="M-8 -4.5L0 0L-8 4.5Z"
        fill="currentColor"
        transform={`translate(${line.tip.x} ${line.tip.y}) rotate(${line.tip.angle})`}
      />
      {label && line.label && (
        <text
          x={line.label.x}
          y={line.label.y}
          textAnchor="middle"
          dominantBaseline="central"
          className={cn(
            "fill-muted-foreground stroke-background stroke-[5px] text-[11px]",
            on && "fill-foreground font-medium",
          )}
          style={{ paintOrder: "stroke" }}
        >
          {label}
        </text>
      )}
    </g>
  );
}

const NODES = { part: Part, area: Area };
const EDGES = { link: Link };

const COLORS = {
  background: "transparent",
  colorScheme: "inherit",
  "--xy-attribution-background-color": "transparent",
} as CSSProperties;

/** Smaller than this, labels are hard to read, so the view follows what is in focus. */
const LEGIBLE = 0.72;
const MOVE_MS = 450;
/** The strip below the drawing for its controls. */
const STRIP = 44;

interface CanvasProps {
  diagram: Diagram;
  title: string;
  focus: Focus | null;
  onSelect: (id: string | undefined) => void;
}

/** The drawing itself, which can be moved and zoomed. */
export function DiagramCanvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({ diagram, title, focus, onSelect }: CanvasProps) {
  const { setViewport, zoomIn, zoomOut } = useReactFlow();
  const space = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = space.current!;
    const measure = () =>
      setSize({
        width: element.clientWidth,
        height: Math.max(0, element.clientHeight - STRIP),
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const both = useMemo(
    () => ({ down: layoutDiagram(diagram, "down"), right: layoutDiagram(diagram, "right") }),
    [diagram],
  );
  // Whichever way it runs, it is the one that can be shown larger.
  const down = fitting(both.down, size) >= fitting(both.right, size);
  const layout = down ? both.down : both.right;

  const frame = useCallback(
    (box: Box, move: boolean) => {
      if (!size.width || !size.height) return;
      const zoom = fitting(box, size);
      void setViewport(
        {
          zoom,
          x: size.width / 2 - (box.x + box.width / 2) * zoom,
          y: size.height / 2 - (box.y + box.height / 2) * zoom,
        },
        { duration: move && !reducedMotion() ? MOVE_MS : 0 },
      );
    },
    [setViewport, size],
  );
  const whole = useCallback(
    (move: boolean) => frame({ x: 0, y: 0, width: layout.width, height: layout.height }, move),
    [frame, layout],
  );
  // A diagram too large to read as a whole is shown around what is in focus.
  const on = focus?.on;
  const shown = useRef<unknown>(undefined);
  useEffect(() => {
    // A new size or direction takes effect at once. Only a change of focus is a movement.
    const move = shown.current === frame;
    shown.current = frame;
    if (!on || fitting(layout, size) >= LEGIBLE) return whole(move);
    const around = bounds([...on].flatMap((id) => layout.parts.get(id) ?? []));
    const room = 48;
    frame(
      {
        x: around.x - room,
        y: around.y - room,
        width: around.width + room * 2,
        height: around.height + room * 2,
      },
      move,
    );
  }, [on, layout, size, frame, whole]);

  const nodes = useMemo(
    (): (PartNode | AreaNode)[] => [
      ...[...layout.groups].map(([id, box]): AreaNode => ({
        id: "group " + id,
        type: "area",
        data: {},
        ...placed(box),
        zIndex: 0,
      })),
      ...diagram.parts.map((part): PartNode => ({
        id: part.id,
        type: "part",
        data: {
          part,
          on: !!focus?.on.has(part.id),
          dim: !!focus && !focus.parts.has(part.id),
          down,
        },
        ...placed(layout.parts.get(part.id)!),
        zIndex: 2,
      })),
    ],
    [diagram, layout, focus, down],
  );
  const edges = useMemo(
    () =>
      diagram.links.map(({ from, to, label, async }, index): LinkEdge => ({
        id: String(index),
        type: "link",
        source: from,
        target: to,
        data: {
          line: layout.lines[index]!,
          label,
          async: !!async,
          on: focus?.travel?.line === index,
          dim: !!focus && !focus.lines.has(index),
        },
        zIndex: 1,
      })),
    [diagram, layout, focus],
  );
  const travel = focus?.travel;
  const line = travel && layout.lines[travel.line]!;
  return (
    <div ref={space} className="size-full">
      <ReactFlow
        aria-label={title}
        nodes={nodes}
        edges={edges}
        nodeTypes={NODES}
        edgeTypes={EDGES}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
        zoomOnScroll={false}
        panOnScroll
        attributionPosition="top-right"
        minZoom={0.1}
        maxZoom={2}
        // Also a press of the button in a part, by mouse or key.
        onNodeClick={(_, { id, type }) => onSelect(type === "part" ? id : undefined)}
        onPaneClick={() => onSelect(undefined)}
        // The page's own colors, in every theme.
        style={COLORS}
      >
        <ViewportPortal>
          {/* Above the lines, which would cross them. */}
          {diagram.groups.map(({ id, label }) => {
            const box = layout.groups.get(id);
            return (
              box && (
                <div
                  key={id}
                  className="pointer-events-none absolute flex h-[28px] items-center px-[8px] text-[12px] text-muted-foreground"
                  style={{ left: box.x, top: box.y, width: box.width }}
                >
                  <span className="truncate bg-background px-[6px]">{label}</span>
                </div>
              )
            );
          })}
          {line && (
            <div
              // Each step starts its journey anew.
              key={`${travel.line} ${travel.back} ${line.path}`}
              aria-hidden="true"
              data-slot="diagram-travel"
              className="absolute top-0 left-0 z-10 size-3 border-2 border-background bg-primary [offset-rotate:0deg] motion-safe:animate-travel motion-reduce:hidden"
              style={{ offsetPath: `path("${travel.back ? line.back : line.path}")` }}
            />
          )}
        </ViewportPortal>
        <Panel position="bottom-right" className="m-2! flex border border-input bg-background">
          <Tool label="Zoom in" icon={ZoomInIcon} onClick={() => void zoomIn()} />
          <Tool label="Zoom out" icon={ZoomOutIcon} onClick={() => void zoomOut()} />
          <Tool label="Show everything" icon={MaximizeIcon} onClick={() => whole(true)} />
        </Panel>
        {diagram.links.some(({ async }) => async) && (
          <Panel
            position="bottom-left"
            className="m-0! flex h-11 items-center gap-2 bg-background px-2 text-xs text-muted-foreground"
          >
            <span aria-hidden="true" className="w-6 border-t border-dashed border-foreground/60" />
            Does not wait for an answer
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}

const placed = ({ x, y, width, height }: Box) => ({ position: { x, y }, width, height });

const Tool = ({
  label,
  icon: Icon,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}) => (
  <Button
    type="button"
    variant="ghost"
    size="icon-sm"
    aria-label={label}
    title={label}
    onClick={onClick}
  >
    <Icon />
  </Button>
);
