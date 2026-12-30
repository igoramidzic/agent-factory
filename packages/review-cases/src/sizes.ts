/**
 * Changes that differ in nothing but their size. Each merges the same few changes to one service, and
 * with them the same bugs, and brings more and more new services in which no bug is known. What a
 * reviewer finds in the smallest and not in a bigger one, it misses because of the size.
 */

import { applyBundle, type Files } from "./bundle";
import { caseOf, type CaseHeader, type Codebase, type ReviewCase } from "./cases";
import type { Change, Source } from "./sources";

/**
 * A big change is not read in full, and what is left out are the last files by their path. So the two
 * services with the bugs are the one near the start and the one at the end.
 */
const SERIES: { host: string; changes: string[] }[] = [
  {
    host: "orders-api",
    changes: ["charge-retries", "partial-refunds", "cancel-orders", "csv-export"],
  },
  { host: "statement-import", changes: ["run-status", "several-invoices", "utf8-names"] },
];
/** How many new services come with it. */
const STEPS = [0, 1, 2, 4, 8];

const CHANGE_SIZE: Codebase = {
  id: "change-size",
  name: "Change size",
  language: "Several",
  about: "The same changes to one service, merged with more and more new ones.",
};
const README = `# Services

Each folder in \`services\` is a service of its own, with its own README.md, AGENTS.md and deployment. They share no code.
`;

const newServices = (count: number) => (count === 1 ? "a new service" : `${count} new services`);
const root = (id: string) => `services/${id}/`;
const inside = (id: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [root(id) + path, text]));

type Placed = { path: string };
/** What is known about a change, once its service has a folder of its own. */
function moved(id: string, { bugs, known }: CaseHeader): Pick<CaseHeader, "bugs" | "known"> {
  const move = <T extends Placed>(place: T): T => ({ ...place, path: root(id) + place.path });
  const said = <T extends { at?: Placed | undefined }>(entry: T): T =>
    entry.at ? { ...entry, at: move(entry.at) } : entry;
  return {
    bugs: bugs.map((bug) => ({
      ...bug,
      places: bug.places.map(move),
      right: bug.right.map(said),
      wrong: bug.wrong.map(said),
    })),
    known: known.map((claim) => ({
      ...claim,
      places: claim.places.map(move),
      examples: claim.examples.map(said),
    })),
  };
}

/** The changes one after the other. Several of them say something in the same line of the README. */
const merged = (files: Files, changes: Change[]): Files =>
  changes.reduce((now, { bundle }) => {
    const { "README.md": _, ...edits } = bundle.edits;
    return applyBundle(now, { ...bundle, edits });
  }, files);

export function sizeCases(sources: Source[]): ReviewCase[] {
  return SERIES.flatMap(({ host, changes: names }) => {
    const service = sources.find(({ codebase }) => codebase.id === host)!;
    const changes = names.map((name) => service.changes.find((change) => change.name === name)!);
    // First those that were written for this. They are small, so with four of them there is still room for
    // all but a few tests.
    const others = sources
      // A real repository is no small service, and has other files with each change.
      .filter((source) => source !== service && !source.commits)
      .sort((a, b) => Number(a.changes.length > 0) - Number(b.changes.length > 0));
    const before = { "README.md": README, ...inside(host, service.files) };
    const known = changes.map(({ header }) => moved(host, header));
    return STEPS.filter((step) => step <= others.length).map((step) => {
      const added = others.slice(0, step);
      const header: CaseHeader = {
        title: [`Release 12 of ${host}`, ...(step ? [`with ${newServices(step)}`] : [])].join(", "),
        author: "sam",
        branch: "release-12",
        description: [
          `Merges what is ready in \`${host}\`:`,
          changes.map(({ header }) => `**${header.title}**\n\n${header.description}`).join("\n"),
          ...(step
            ? [
                "New services, which go live with this release:",
                added.map(({ codebase }) => `- \`${codebase.id}\`: ${codebase.about}`).join("\n"),
              ]
            : []),
        ].join("\n\n"),
        bugs: known.flatMap(({ bugs }) => bugs),
        known: known.flatMap((entry) => entry.known),
      };
      return caseOf(CHANGE_SIZE, `${host}-${step}`, {
        header,
        before,
        after: Object.assign(
          { ...before, ...inside(host, merged(service.files, changes)) },
          ...added.map(({ codebase, files }) => inside(codebase.id, files)),
        ) as Files,
        size: step,
      });
    });
  });
}
