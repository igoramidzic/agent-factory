/**
 * A diagram as a chat's agent writes it: what there is and what travels between it, never
 * where it goes on the page. The service checks it and its clients lay it out and draw it.
 */

import { z } from "zod";

/** What still fits a panel, and a person's attention. Texts are counted in characters. */
export const diagramLimits = {
  parts: 40,
  groups: 10,
  links: 80,
  flows: 8,
  steps: 20,
  files: 8,
  id: 40,
  label: 40,
  note: 300,
  say: 200,
  sends: 100,
  file: 740,
};

/** What a part is, which decides its picture. */
export const PART_KINDS = [
  "person",
  "client",
  "service",
  "module",
  "database",
  "storage",
  "cache",
  "queue",
  "job",
  "external",
] as const;
export type PartKind = (typeof PART_KINDS)[number];

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u, "Use one line without control characters");
const id = z
  .string()
  .max(diagramLimits.id)
  .regex(/^[\w.-]+$/, "Use letters, digits, hyphens, underscores and dots");

const partSchema = z.strictObject({
  id,
  label: line(diagramLimits.label),
  kind: z.enum(PART_KINDS),
  /** The group it stands in. */
  group: id.optional(),
  /** What it does, shown once the part is selected. */
  note: line(diagramLimits.note).optional(),
  /** Where the code shows it: `path`, `path:12-40`, or `repository//path` for another repository. */
  files: z.array(line(diagramLimits.file)).max(diagramLimits.files).optional(),
});
const linkSchema = z.strictObject({
  from: id,
  to: id,
  label: line(diagramLimits.label).optional(),
  /** Nobody waits for an answer, such as an event or a queued job. */
  async: z.boolean().optional(),
});
const stepSchema = z.strictObject({
  from: id,
  /** Left out for work that a part does by itself. */
  to: id.optional(),
  /** What happens, in one sentence. */
  say: line(diagramLimits.say),
  /** What travels, such as `POST /v1/orders`. */
  sends: line(diagramLimits.sends).optional(),
});
const flowSchema = z.strictObject({
  title: line(diagramLimits.label),
  steps: z.array(stepSchema).min(1).max(diagramLimits.steps),
});
export type DiagramPart = z.infer<typeof partSchema>;
export type DiagramLink = z.infer<typeof linkSchema>;
export type DiagramStep = z.infer<typeof stepSchema>;
export type DiagramFlow = z.infer<typeof flowSchema>;

/** Whether a step runs along a link. An answer comes back along the link of its question. */
export const onLink = (step: Pick<DiagramStep, "from" | "to">, link: DiagramLink) =>
  (link.from === step.from && link.to === step.to) ||
  (link.from === step.to && link.to === step.from);

export const diagramSchema = z
  .strictObject({
    groups: z
      .array(z.strictObject({ id, label: line(diagramLimits.label) }))
      .max(diagramLimits.groups)
      .default([]),
    parts: z.array(partSchema).min(1).max(diagramLimits.parts),
    links: z.array(linkSchema).max(diagramLimits.links).default([]),
    flows: z.array(flowSchema).max(diagramLimits.flows).default([]),
  })
  .superRefine(({ groups, parts, links, flows }, context) => {
    const problem = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    const unique = (list: "groups" | "parts", items: { id: string }[]) => {
      const seen = new Set<string>();
      for (const [index, item] of items.entries()) {
        if (seen.has(item.id)) problem([list, index, "id"], `"${item.id}" is used twice`);
        seen.add(item.id);
      }
      return seen;
    };
    const groupIds = unique("groups", groups);
    const partIds = unique("parts", parts);
    for (const [index, { group }] of parts.entries())
      if (group !== undefined && !groupIds.has(group))
        problem(["parts", index, "group"], `No group has the id "${group}"`);

    /** A link or step can only stand between parts that are there. */
    const known = (path: (string | number)[], ends: Record<string, string | undefined>) => {
      let all = true;
      for (const [end, part] of Object.entries(ends)) {
        if (part === undefined || partIds.has(part)) continue;
        all = false;
        problem(
          [...path, end],
          groupIds.has(part)
            ? `"${part}" is a group. Name one of its parts`
            : `No part has the id "${part}"`,
        );
      }
      return all;
    };
    const joined = new Set<string>();
    for (const [index, { from, to }] of links.entries()) {
      if (!known(["links", index], { from, to })) continue;
      if (from === to) problem(["links", index], `Joins "${from}" to itself`);
      const pair = from + " " + to;
      if (joined.has(pair))
        problem(["links", index], `Repeats the link from "${from}" to "${to}". Keep one`);
      joined.add(pair);
    }
    for (const [flow, { steps }] of flows.entries())
      for (const [index, step] of steps.entries()) {
        const { from, to } = step;
        const path = ["flows", flow, "steps", index];
        if (!known(path, { from, to }) || to === undefined) continue;
        if (from === to) problem(path, `Leave out "to" for work inside "${from}"`);
        else if (!links.some((link) => onLink(step, link)))
          problem(
            path,
            `No link joins "${from}" and "${to}". Add it, or go through the parts between them`,
          );
      }
  });
export type Diagram = z.infer<typeof diagramSchema>;

/** What is told at once of a diagram that has much wrong with it. */
const PROBLEMS = 10;

/** Reads a diagram, or says what is wrong with it and where, in words its author can act on. */
export function parseDiagram(content: string): { diagram: Diagram } | { problems: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    return { problems: [`It is not valid JSON: ${(error as Error).message}`] };
  }
  const read = diagramSchema.safeParse(value);
  if (read.success) return { diagram: read.data };
  const problems = read.error.issues.map(({ path, message }) => {
    const place = path.map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`));
    return (path.length ? place.join("").replace(/^\./, "") + ": " : "") + message;
  });
  const more = problems.length - PROBLEMS;
  return {
    problems: more > 0 ? [...problems.slice(0, PROBLEMS), `And ${more} more`] : problems,
  };
}

/** A part's file without the lines it names. */
export const filePath = (file: string) => file.replace(/:\d+(?:-\d+)?$/, "").replace(/^\.\//, "");
/** The lines a part's file names, if it names any. */
export function fileLines(file: string): { start: number; end: number } | undefined {
  const [, start, end = start] = /:(\d+)(?:-(\d+))?$/.exec(file) ?? [];
  return start === undefined ? undefined : { start: Number(start), end: Number(end) };
}
