/** Where the parts of a diagram stand and how the lines between them run. */

import { graphlib, layout as dagre } from "@dagrejs/dagre";
import type { DrawnDiagram, DrawnPart } from "@/lib/diagram-fold";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Point = { x: number; y: number };
type Drawn = Pick<DrawnDiagram, "parts" | "groups" | "links">;
export interface Line {
  /** From its start to its end, and the other way for what comes back along it. */
  path: string;
  back: string;
  /** Where the arrow's tip is, and where it points, in degrees clockwise from the right. */
  tip: Point & { angle: number };
  label?: Point;
}
export interface DiagramLayout {
  width: number;
  height: number;
  parts: Map<string, Box>;
  groups: Map<string, Box>;
  /** In the order of the diagram's links. */
  lines: Line[];
}
export type Direction = "down" | "right";

/** The part's box leaves this much beside its label: padding, picture and borders. */
const BESIDE = 46;
const LETTER = 8.3;
const WIDTH = { min: 100, max: 212 };
/** Room around the parts of a group. Its label stands above them. */
const PADDING = 14;
const HEADING = 28;
const MARGIN = 16;
/** How far apart lines leave the same side of a part. */
const SPREAD = 22;

/** A part's box fits its label, estimated so that nothing has to be drawn first. */
function partSize({ label, folded }: DrawnPart) {
  const width = label.length * LETTER + BESIDE;
  // The box shows two lines at most. A folded group says below them how many parts it has.
  return {
    width: Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, width))),
    height: (width > WIDTH.max ? 60 : 42) + (folded ? 14 : 0),
  };
}

const labelSize = (label: string) => ({ width: label.length * 6 + 12, height: 18 });

// A part and a group may share an id.
const node = (id: string) => "part " + id;
const cluster = (id: string) => "group " + id;

/**
 * The links that go back to where a call came from. Turning them around leaves no cycle, so the
 * layout can run one way. It starts from people and clients, since a request does, and then from
 * parts that nothing calls. Left alone, dagre would put a client that gets an answer at the end.
 *
 * Groups come first, each as a whole. A part that answers the group above it then stands in that
 * group's place, and no group is stretched around what it calls.
 */
function goingBack({ parts, links }: Drawn): Set<number> {
  const called = new Set(links.map(({ to }) => to));
  const first = ({ id, kind }: DrawnPart) =>
    kind === "person" ? 0 : kind === "client" ? 1 : called.has(id) ? 3 : 2;
  const ordered = [...parts].sort((a, b) => first(a) - first(b));
  const back = new Set<number>();
  const turnAround = (
    nameOf: (id: string) => string,
    among: (from: string, to: string) => boolean,
  ) => {
    const next = new Map<string, { to: string; index: number }[]>();
    for (const [index, { from, to }] of links.entries())
      if (among(from, to))
        next.set(nameOf(from), [...(next.get(nameOf(from)) ?? []), { to: nameOf(to), index }]);
    const seen = new Set<string>();
    const above = new Set<string>();
    const visit = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      above.add(name);
      for (const { to, index } of next.get(name) ?? [])
        if (above.has(to)) back.add(index);
        else visit(to);
      above.delete(name);
    };
    for (const { id } of ordered) visit(nameOf(id));
  };
  const units = new Map(
    parts.map(({ id, group }) => [id, group === undefined ? node(id) : cluster(group)]),
  );
  const together = (from: string, to: string) => units.get(from) === units.get(to);
  turnAround(
    (id) => units.get(id)!,
    (from, to) => !together(from, to),
  );
  turnAround(node, together);
  return back;
}

export function layoutDiagram(diagram: Drawn, direction: Direction): DiagramLayout {
  const { parts, groups, links } = diagram;
  const down = direction === "down";
  const graph = new graphlib.Graph({ compound: true, multigraph: true });
  graph.setGraph({
    rankdir: down ? "TB" : "LR",
    // Side by side, groups need room for the label above their parts.
    nodesep: groups.length && !down ? 48 : 32,
    edgesep: 20,
    ranksep: groups.length ? 56 : 44,
  });
  graph.setDefaultEdgeLabel(() => ({}));
  const used = new Set(parts.map((part) => part.group));
  for (const { id } of groups) if (used.has(id)) graph.setNode(cluster(id), {});
  for (const part of parts) {
    const { id, group } = part;
    graph.setNode(node(id), partSize(part));
    if (group !== undefined) graph.setParent(node(id), cluster(group));
  }
  const back = goingBack(diagram);
  const edges = links.map(({ from, to }, index) => ({
    v: node(back.has(index) ? to : from),
    w: node(back.has(index) ? from : to),
    name: String(index),
  }));
  for (const [index, edge] of edges.entries()) {
    const { label } = links[index]!;
    graph.setEdge(edge, label ? { ...labelSize(label), labelpos: "c" } : {});
  }
  dagre(graph);

  const placed = new Map<string, Box>();
  for (const { id } of parts) {
    const { x, y, width, height } = graph.node(node(id)) as Box;
    placed.set(id, { x: x - width / 2, y: y - height / 2, width, height });
  }
  const around = new Map<string, Box>();
  for (const { id } of groups) {
    const inside = parts.filter(({ group }) => group === id).map((part) => placed.get(part.id)!);
    if (!inside.length) continue;
    const box = bounds(inside);
    around.set(id, {
      x: box.x - PADDING,
      y: box.y - HEADING,
      width: box.width + PADDING * 2,
      height: box.height + HEADING + PADDING,
    });
  }

  // Along is the way the diagram runs, across is the other axis.
  const along = (point: Point) => (down ? point.y : point.x);
  const across = (point: Point) => (down ? point.x : point.y);
  const middle = (id: string): Point => {
    const box = placed.get(id)!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const routes = links.map(({ from, to }, index) => {
    const edge = graph.edge(edges[index]!) as { points: Point[] } & Partial<Point>;
    // Its first and last points are where dagre meets the boxes. Ports take their place.
    const via = edge.points.slice(1, -1);
    if (back.has(index)) via.reverse();
    return { from, to, via, label: edge, start: middle(from), end: middle(to) };
  });
  const sides = new Map<string, { toward: number; set: (point: Point) => void }[]>();
  for (const route of routes) {
    const forward = along(route.start) <= along(route.end);
    const port = (id: string, after: boolean, toward: Point, set: (point: Point) => void) => {
      const side = id + (after ? " after" : " before");
      const all = sides.get(side) ?? [];
      all.push({ toward: across(toward), set });
      sides.set(side, all);
    };
    port(route.from, forward, route.via[0] ?? route.end, (point) => (route.start = point));
    port(route.to, !forward, route.via.at(-1) ?? route.start, (point) => (route.end = point));
  }
  for (const [side, ports] of sides) {
    const at = side.lastIndexOf(" ");
    const box = placed.get(side.slice(0, at))!;
    const after = side.slice(at + 1) === "after";
    const length = down ? box.width : box.height;
    const gap = Math.min(SPREAD, (length * 0.75) / ports.length);
    ports.sort((a, b) => a.toward - b.toward);
    for (const [index, { set }] of ports.entries()) {
      const offset = length / 2 + (index - (ports.length - 1) / 2) * gap;
      set(
        down
          ? { x: box.x + offset, y: after ? box.y + box.height : box.y }
          : { x: after ? box.x + box.width : box.x, y: box.y + offset },
      );
    }
  }

  // Everything moves so that it starts at the margin.
  const labels = routes.map(({ label }, index) => {
    const text = links[index]!.label;
    return text ? { x: label.x!, y: label.y!, ...labelSize(text) } : undefined;
  });
  const whole = bounds([
    ...placed.values(),
    ...around.values(),
    ...routes.flatMap(({ via }) => via.map((point) => ({ ...point, width: 0, height: 0 }))),
    ...labels.flatMap((at) =>
      at ? [{ ...at, x: at.x - at.width / 2, y: at.y - at.height / 2 }] : [],
    ),
  ]);
  const moved = <P extends Point>(point: P): P => ({
    ...point,
    x: point.x - whole.x + MARGIN,
    y: point.y - whole.y + MARGIN,
  });
  const all = (boxes: Map<string, Box>) => new Map([...boxes].map(([id, box]) => [id, moved(box)]));
  return {
    width: whole.width + MARGIN * 2,
    height: whole.height + MARGIN * 2,
    parts: all(placed),
    groups: all(around),
    lines: routes.map(({ start, via, end }, index) => {
      const points = [start, ...via, end].map(moved);
      const forward = along(start) <= along(end);
      const label = labels[index];
      return {
        path: curve(points, down),
        back: curve([...points].reverse(), down),
        tip: { ...points.at(-1)!, angle: (down ? 90 : 0) + (forward ? 0 : 180) },
        ...(label && { label: moved({ x: label.x, y: label.y }) }),
      };
    }),
  };
}

export function bounds(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

/** A line through the points that leaves and meets every one of them straight on. */
function curve(points: readonly Point[], down: boolean): string {
  const n = (value: number) => Math.round(value * 10) / 10;
  return points
    .map((to, index) => {
      const from = points[index - 1];
      if (!from) return `M${n(to.x)} ${n(to.y)}`;
      if (down ? from.x === to.x : from.y === to.y) return `L${n(to.x)} ${n(to.y)}`;
      const half = down ? (from.y + to.y) / 2 : (from.x + to.x) / 2;
      const [a, b] = down
        ? [`${n(from.x)} ${n(half)}`, `${n(to.x)} ${n(half)}`]
        : [`${n(half)} ${n(from.y)}`, `${n(half)} ${n(to.y)}`];
      return `C${a} ${b} ${n(to.x)} ${n(to.y)}`;
    })
    .join("");
}

/** How large a box can be shown in a space, without growing past its own size. */
export const fitting = (
  box: { width: number; height: number },
  space: { width: number; height: number },
) => Math.min(1, space.width / box.width, space.height / box.height);
