/** What of a diagram is drawn: a folded group is one box that stands for all of its parts. */

import type { Diagram, DiagramLink, DiagramPart, DiagramStep } from "@af/core/api-contract";

export type DrawnPart = DiagramPart & {
  /** This box is a group with so many parts in it. */
  folded?: { group: string; parts: number };
};
export interface DrawnDiagram {
  parts: DrawnPart[];
  /** Those that are open. */
  groups: Diagram["groups"];
  links: DiagramLink[];
  /** The box a part is in: its own, or that of its folded group. */
  boxOf: (part: string) => string;
}

/** The groups that have parts, which are the ones to fold. */
export const foldable = ({ groups, parts }: Diagram) =>
  groups.filter(({ id }) => parts.some(({ group }) => group === id));

/** With more parts than this, a diagram starts with its groups folded, to be opened one by one. */
const MANY = 20;
export function foldedAtFirst(diagram: Diagram): ReadonlySet<string> {
  const groups = foldable(diagram);
  const folds = diagram.parts.length > MANY && groups.length > 1;
  return new Set(folds ? groups.map(({ id }) => id) : []);
}

export function foldDiagram(diagram: Diagram, folded: ReadonlySet<string>): DrawnDiagram {
  const boxes = new Map<string, string>();
  const parts = new Map<string, DrawnPart>();
  for (const part of diagram.parts) {
    const group = diagram.groups.find(({ id }) => id === part.group && folded.has(id));
    // No part can have an id with a space in it.
    const id = group ? "group " + group.id : part.id;
    boxes.set(part.id, id);
    if (!group) {
      parts.set(id, part);
      continue;
    }
    const box = parts.get(id);
    const starts = part.kind === "person" || part.kind === "client";
    parts.set(id, {
      id,
      label: group.label,
      // Where people or clients are in it, requests start there. The picture is the group's own.
      kind: starts ? part.kind : (box?.kind ?? "module"),
      folded: { group: group.id, parts: (box?.folded?.parts ?? 0) + 1 },
    });
  }
  const boxOf = (part: string) => boxes.get(part)!;

  // Links that now run between the same two boxes are one, called what they have in common.
  const links = new Map<string, DiagramLink>();
  for (const link of diagram.links) {
    const [from, to] = [boxOf(link.from), boxOf(link.to)];
    if (from === to) continue;
    const key = JSON.stringify([from, to]);
    const same = links.get(key);
    const label = !same || same.label === link.label ? link.label : undefined;
    const async = link.async && (!same || same.async);
    links.set(key, { from, to, ...(label && { label }), ...(async && { async }) });
  }
  return {
    parts: [...parts.values()],
    groups: diagram.groups.filter(({ id }) => !folded.has(id)),
    links: [...links.values()],
    boxOf,
  };
}

/** A step between the boxes that are drawn. Between parts of one folded group, it is work inside. */
export function drawnStep({ boxOf }: DrawnDiagram, step: DiagramStep) {
  const from = boxOf(step.from);
  const to = step.to && boxOf(step.to);
  return { from, ...(to && to !== from && { to }) };
}
