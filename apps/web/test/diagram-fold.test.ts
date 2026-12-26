import { parseDiagram, type Diagram } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { drawnStep, foldable, foldDiagram } from "../src/lib/diagram-fold";
import { layoutDiagram } from "../src/lib/diagram-layout";

const part = (id: string, kind: string, group?: string) => ({
  id,
  label: "The " + id,
  kind,
  group,
});
const read = parseDiagram(
  JSON.stringify({
    groups: [
      { id: "clients", label: "Clients" },
      // A group may be called what a part is.
      { id: "api", label: "API service" },
      { id: "empty", label: "Nothing yet" },
    ],
    parts: [
      part("db", "database"),
      part("api", "service", "api"),
      part("auth", "module", "api"),
      part("cli", "client", "clients"),
      part("web", "client", "clients"),
    ],
    links: [
      { from: "cli", to: "auth", label: "HTTPS" },
      { from: "web", to: "auth", label: "HTTPS" },
      { from: "web", to: "api", label: "SSE" },
      { from: "auth", to: "api" },
      { from: "auth", to: "db", async: true },
      { from: "api", to: "db" },
      { from: "db", to: "api", async: true },
    ],
  }),
) as { diagram: Diagram };
const { diagram } = read;

it("draws a folded group as one box that takes over its parts' links", () => {
  expect(foldable(diagram).map(({ id }) => id)).toEqual(["clients", "api"]);
  const drawn = foldDiagram(diagram, new Set(["api"]));
  expect(drawn.groups.map(({ id }) => id)).toEqual(["clients", "empty"]);
  expect(drawn.parts.map(({ id, label, folded }) => [id, label, folded?.parts])).toEqual([
    ["db", "The db", undefined],
    ["group api", "API service", 2],
    ["cli", "The cli", undefined],
    ["web", "The web", undefined],
  ]);
  expect(drawn.links).toEqual([
    { from: "cli", to: "group api", label: "HTTPS" },
    // Two links with different labels, and one that waits beside one that does not.
    { from: "web", to: "group api" },
    { from: "group api", to: "db" },
    { from: "db", to: "group api", async: true },
  ]);
});

it("keeps what links have in common where both ends are folded", () => {
  const drawn = foldDiagram(diagram, new Set(["clients", "api"]));
  expect(drawn.links[0]).toEqual({ from: "group clients", to: "group api" });
  const { links, ...rest } = diagram;
  const same = foldDiagram({ ...rest, links: links.slice(0, 2) }, new Set(["clients", "api"]));
  expect(same.links).toEqual([{ from: "group clients", to: "group api", label: "HTTPS" }]);
  // Requests still start at the top, though nothing says so but the parts inside.
  const { parts } = layoutDiagram(drawn, "down");
  expect(parts.get("group clients")!.y).toBeLessThan(parts.get("group api")!.y);
  expect(parts.get("group api")!.y).toBeLessThan(parts.get("db")!.y);
});

it("is the diagram itself while nothing is folded", () => {
  const { parts, groups, links } = foldDiagram(diagram, new Set());
  expect({ parts, groups, links }).toEqual({
    parts: diagram.parts,
    groups: diagram.groups,
    links: diagram.links,
  });
});

it("takes a step inside a folded group for work of that group", () => {
  const drawn = foldDiagram(diagram, new Set(["api"]));
  const step = (from: string, to?: string) =>
    drawnStep(drawn, { from, say: "", ...(to && { to }) });
  expect(step("web", "auth")).toEqual({ from: "web", to: "group api" });
  expect(step("auth", "api")).toEqual({ from: "group api" });
  expect(step("auth")).toEqual({ from: "group api" });
  expect(step("cli")).toEqual({ from: "cli" });
});
