import { parseDiagram, type Diagram } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { fitting, layoutDiagram, type Box, type Direction } from "../src/lib/diagram-layout";

const read = (value: object): Diagram => {
  const result = parseDiagram(JSON.stringify(value));
  if ("problems" in result) throw new Error(result.problems.join("\n"));
  return result.diagram;
};
const part = (id: string, kind = "service", group?: string) => ({
  id,
  label: "The " + id,
  kind,
  ...(group && { group }),
});
const link = (pair: string, label?: string) => {
  const [from, to] = pair.split(">");
  return { from, to, ...(label && { label }) };
};
const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
const inside = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
const middle = ({ x, y, width, height }: Box) => ({ x: x + width / 2, y: y + height / 2 });
/** The numbers of a path, as points. */
const points = (path: string) => {
  const all = path.match(/-?[\d.]+/g)!.map(Number);
  return Array.from({ length: all.length / 2 }, (_, n) => ({ x: all[n * 2]!, y: all[n * 2 + 1]! }));
};

// The database is listed first and the client last, as an agent might.
const chat = read({
  groups: [
    { id: "clients", label: "Clients" },
    { id: "api", label: "API" },
  ],
  parts: [
    part("db", "database"),
    part("stream", "service", "api"),
    part("turn", "job", "api"),
    part("auth", "service", "api"),
    part("cli", "client", "clients"),
    part("web", "client", "clients"),
  ],
  links: [
    link("cli>auth"),
    link("web>auth", "HTTPS"),
    link("auth>turn"),
    link("turn>db"),
    link("db>stream", "NOTIFY"),
    link("stream>web", "SSE"),
  ],
});

it("runs from the clients to what they call, though answers go back up", () => {
  for (const direction of ["down", "right"] satisfies Direction[]) {
    const { parts, groups } = layoutDiagram(chat, direction);
    const at = (id: string) => middle(parts.get(id)!)[direction === "down" ? "y" : "x"];
    expect(at("web")).toBe(at("cli"));
    expect(at("web")).toBeLessThan(at("auth"));
    expect(at("auth")).toBeLessThan(at("turn"));
    // What the database answers through stays with its group, above the database.
    expect(at("stream")).toBeLessThan(at("db"));
    expect(at("turn")).toBeLessThan(at("db"));
    expect(apart(groups.get("api")!, parts.get("db")!)).toBe(true);
  }
});

/** Always the same mixture, with cycles in it. */
const dense = read({
  groups: ["a", "b", "c", "d", "empty"].map((id) => ({ id, label: "Group " + id })),
  parts: Array.from({ length: 36 }, (_, n) =>
    part("p" + n, n % 9 ? "module" : "client", n % 5 < 4 ? "abcd"[n % 5] : undefined),
  ),
  links: [
    ...new Map(
      Array.from({ length: 60 }, (_, n) => [(n * 7) % 36, (n * 11 + 5) % 36] as const)
        .filter(([from, to]) => from !== to)
        .map(([from, to]) => [`p${from}>p${to}`, link(`p${from}>p${to}`, from % 3 ? "" : "calls")]),
    ).values(),
  ],
});

it("keeps parts and groups apart, and everything within the drawing", () => {
  for (const diagram of [chat, dense])
    for (const direction of ["down", "right"] satisfies Direction[]) {
      const { width, height, parts, groups, lines } = layoutDiagram(diagram, direction);
      const drawing = { x: 0, y: 0, width, height };
      const placed = [...parts];
      expect(placed).toHaveLength(diagram.parts.length);
      expect(lines).toHaveLength(diagram.links.length);
      expect(groups.has("empty")).toBe(false);
      for (const [index, [id, box]] of placed.entries()) {
        expect(inside(box, drawing), id).toBe(true);
        for (const [other, its] of placed.slice(index + 1))
          expect(apart(box, its), `${id} and ${other}`).toBe(true);
        const { group } = diagram.parts.find((each) => each.id === id)!;
        for (const [name, area] of groups)
          expect(name === group ? inside(box, area) : apart(box, area), `${id} in ${name}`).toBe(
            true,
          );
      }
      const areas = [...groups];
      for (const [index, [name, area]] of areas.entries())
        for (const [other, its] of areas.slice(index + 1))
          expect(apart(area, its), `${name} and ${other}`).toBe(true);
    }
});

it("draws each line from the edge of one part to the edge of the other, and back again", () => {
  for (const diagram of [chat, dense])
    for (const direction of ["down", "right"] satisfies Direction[]) {
      const { parts, lines } = layoutDiagram(diagram, direction);
      const onEdge = ({ x, y }: { x: number; y: number }, box: Box) => {
        const near = (a: number, b: number) => Math.abs(a - b) < 0.2;
        return direction === "down"
          ? (near(y, box.y) || near(y, box.y + box.height)) && x > box.x && x < box.x + box.width
          : (near(x, box.x) || near(x, box.x + box.width)) && y > box.y && y < box.y + box.height;
      };
      for (const [index, { from, to, label }] of diagram.links.entries()) {
        const { path, back, tip, label: place } = lines[index]!;
        const there = points(path);
        expect(onEdge(there[0]!, parts.get(from)!), `${from} to ${to}`).toBe(true);
        expect(onEdge(there.at(-1)!, parts.get(to)!), `${from} to ${to}`).toBe(true);
        expect(onEdge(tip, parts.get(to)!)).toBe(true);
        expect(points(back)).toEqual([...there].reverse());
        expect(!!place).toBe(!!label);
      }
    }
});

it("shows a drawing as large as its space allows, and no larger than it is", () => {
  expect(fitting({ width: 200, height: 100 }, { width: 100, height: 100 })).toBe(0.5);
  expect(fitting({ width: 200, height: 100 }, { width: 900, height: 900 })).toBe(1);
});
