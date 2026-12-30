/**
 * What the reviewer and the judge are told: every version of it, what changed from one to the next,
 * and which evaluations tried it. A version is a hash, so auto review keeps the text beside it.
 */

import { reviewDiff, type ReviewDiff } from "@af/core";
import { changesOf, linesOf } from "@af/review-cases";
import { diffWordsWithSpace } from "diff";
import type { Database, Query } from "../database";
import { NotFound } from "../http";
import { grouped } from "./score";
import {
  TOLD,
  trialRows,
  type Contender,
  type EvaluationKind,
  type InstructionsFor,
} from "./trials";

/** `prompt`: what the model is told. `tool`: one that it can call. `limit`: how much it gets. */
export interface Instruction {
  kind: "prompt" | "tool" | "limit";
  name: string;
  text: string;
}

/** A part that is not the same in two versions. */
export interface InstructionChange extends Omit<Instruction, "text"> {
  change: "added" | "removed" | "changed";
  lines: { added: number; removed: number };
}

type DiffLine = ReviewDiff["files"][number]["lines"][number];
export interface InstructionLine extends DiffLine {
  /** From where to where its words are new or gone, if most of the line stayed the same. */
  marks: [from: number, to: number][];
}

/** An evaluation, as far as it takes to tell it from others. */
export interface EvaluationRef {
  id: string;
  name: string;
  kind: EvaluationKind;
  instructions: Record<InstructionsFor, string[]>;
  createdAt: Date;
  /** None of its trials is left. */
  finished: boolean;
  models: Contender[];
}

/** People call a version by the day on which it was new. That depends on where they are. */
export interface KnownVersion {
  version: string;
  for: InstructionsFor;
  /** When auto review or an evaluation first ran with it. */
  since: Date;
}

export interface InstructionsVersion extends KnownVersion {
  /** Auto review uses it now. */
  inUse: boolean;
  /** Only the version is known. It is from before auto review kept the text. */
  lost: boolean;
  /** Those that tried it, the newest first. */
  evaluations: EvaluationRef[];
  /** Null: there is none before it, or the text of one of the two is lost. */
  changes: InstructionChange[] | null;
}

export interface InstructionsDetail extends InstructionsVersion {
  parts: Instruction[];
  /** The version that it is compared with, and what is not the same. */
  against: {
    version: string;
    since: Date;
    changes: (InstructionChange & { diff: InstructionLine[] })[];
  } | null;
  /** Others of the same kind that it can be compared with, the newest first. */
  others: Pick<InstructionsVersion, "version" | "since" | "inUse">[];
}

interface Kept extends KnownVersion {
  /** Null: it is from before auto review kept the text. */
  parts: Instruction[] | null;
}

const REFERENCE = `jsonb_build_object('id',e.id,'name',e.name,'kind',e.kind,
  'createdAt',e.created_at,'finished',NOT EXISTS (SELECT FROM trials t WHERE t.evaluation_id=e.id
    AND t.status IN ('queued','running')),
  'instructions',(SELECT ${TOLD} FROM trials t WHERE t.evaluation_id=e.id),
  'models',(SELECT coalesce(jsonb_agg(jsonb_build_object('model',m.model,'effort',m.effort)
    ORDER BY m.first),'[]') FROM (SELECT t.model,t.effort,min(t.position) AS first FROM trials t
    WHERE t.evaluation_id=e.id GROUP BY 1,2) m))`;
/** A time is a text inside of JSON. */
const refOf = (ref: EvaluationRef): EvaluationRef => ({
  ...ref,
  createdAt: new Date(ref.createdAt),
});

/** The versions that trials name, once for each evaluation. */
const USED = `(SELECT DISTINCT evaluation_id,'reviewer' AS kind,reviewer_version AS version FROM trials
    WHERE reviewer_version IS NOT NULL
  UNION ALL SELECT DISTINCT evaluation_id,'judge',judge_version FROM trials
    WHERE judge_version IS NOT NULL)`;
/** Every version that was kept or used. An evaluation can be older than the text that was kept. */
const VERSIONS = `(SELECT version,kind AS for,least(i.since,u.since) AS since,i.parts
  FROM instructions i FULL JOIN (SELECT used.version,used.kind,min(e.created_at) AS since
    FROM ${USED} used JOIN evaluations e ON e.id=used.evaluation_id GROUP BY 1,2) u USING (version,kind))`;

/** Every version, the oldest first. */
export const knownVersions = (database: Database): Promise<KnownVersion[]> =>
  database.read("reviews", (db) =>
    trialRows<KnownVersion>(
      db,
      `SELECT version,v.for,since FROM ${VERSIONS} v ORDER BY since,version`,
    ),
  );

/** Every version, the oldest first, with who used it. */
async function versionsIn(db: Query) {
  const kept = await trialRows<Kept>(db, `SELECT * FROM ${VERSIONS} v ORDER BY since,version`);
  const used = await trialRows<{ version: string; by: EvaluationRef }>(
    db,
    `SELECT u.version,${REFERENCE} AS by FROM ${USED} u JOIN evaluations e ON e.id=u.evaluation_id
     ORDER BY e.created_at DESC,e.id`,
  );
  const [inUse] = await trialRows<Record<InstructionsFor, string | null>>(
    db,
    "SELECT reviewer_version AS reviewer,judge_version AS judge FROM settings",
  );
  const users = grouped(used, ({ version }) => version);
  return {
    kept,
    usedBy: ({ version }: Kept) => (users.get(version) ?? []).map(({ by }) => refOf(by)),
    isUsed: (one: Kept) => inUse?.[one.for] === one.version,
  };
}

const keyOf = ({ kind, name }: Pick<Instruction, "kind" | "name">) => `${kind} ${name}`;

/** As a file, whose last line ends like the others. */
const fileOf = (text: string | undefined): Record<string, string> =>
  text === undefined ? {} : { text: text + "\n" };

/** Where less than this stayed the same, the words that did are only in the way. */
const ALIKE = 0.5;

/** Prompts have long lines, in which a single word can be what changed. */
function marked(lines: DiffLine[]): InstructionLine[] {
  const all = lines.map((line): InstructionLine => ({ ...line, marks: [] }));
  const isGone = (line: DiffLine | undefined) => !!line?.old && !line.new;
  const isNew = (line: DiffLine | undefined) => !!line?.new && !line.old;
  /** Marks a part of some lines, which are taken as one text without their first characters. */
  const mark = (group: InstructionLine[], from: number, to: number) => {
    let start = 0;
    for (const line of group) {
      const end = start + line.text.length;
      const [first, last] = [Math.max(from, start), Math.min(to, end - 1)];
      // A space alone says nothing.
      if (first < last && line.text.slice(first - start + 1, last - start + 1).trim())
        line.marks.push([first - start + 1, last - start + 1]);
      start = end;
    }
  };
  for (let at = 0; at < all.length; at++) {
    if (!isGone(all[at])) continue;
    let middle = at;
    while (isGone(all[middle])) middle++;
    let end = middle;
    while (isNew(all[end])) end++;
    const [gone, added] = [all.slice(at, middle), all.slice(middle, end)];
    at = end - 1;
    const textOf = (group: InstructionLine[]) =>
      group.map(({ text }) => text.slice(1) + "\n").join("");
    const [before, after] = [textOf(gone), textOf(added)];
    const parts = diffWordsWithSpace(before, after);
    const same = parts.reduce((n, p) => n + (p.added || p.removed ? 0 : p.value.length), 0);
    if (same < ALIKE * Math.max(before.length, after.length)) continue;
    let [old, now] = [0, 0];
    for (const { value, added: isAdded, removed } of parts) {
      if (removed) mark(gone, old, old + value.length);
      if (isAdded) mark(added, now, now + value.length);
      if (!isAdded) old += value.length;
      if (!removed) now += value.length;
    }
  }
  return all;
}

/** What is not the same in two versions, in the order of the parts. */
export function changesBetween(before: Instruction[], after: Instruction[]) {
  const [had, has] = [before, after].map((parts) => new Map(parts.map((p) => [keyOf(p), p.text])));
  const parts = new Map([...after, ...before].map((part) => [keyOf(part), part]));
  return [...parts].flatMap(([key, { kind, name }]) => {
    const [old, now] = [had!.get(key), has!.get(key)];
    if (old === now) return [];
    const change = changesOf(fileOf(old), fileOf(now));
    return [
      {
        kind,
        name,
        change:
          old === undefined
            ? ("added" as const)
            : now === undefined
              ? ("removed" as const)
              : ("changed" as const),
        lines: linesOf(change),
        diff: marked(reviewDiff(change, { agent: true }).files[0]?.lines ?? []),
      },
    ];
  });
}
const withoutDiff = (changes: ReturnType<typeof changesBetween>): InstructionChange[] =>
  changes.map(({ diff: _, ...change }) => change);

/** Null: the text of one of them is lost, or there is nothing to compare it with. */
const changesFrom = (before: Kept | undefined, after: Kept) =>
  before?.parts && after.parts ? changesBetween(before.parts, after.parts) : null;

type Versions = Awaited<ReturnType<typeof versionsIn>>;

function described({ kept, usedBy, isUsed }: Versions, one: Kept): InstructionsVersion {
  const mine = kept.filter((other) => other.for === one.for);
  const changes = changesFrom(mine[mine.indexOf(one) - 1], one);
  return {
    version: one.version,
    for: one.for,
    since: one.since,
    inUse: isUsed(one),
    lost: !one.parts,
    evaluations: usedBy(one),
    changes: changes && withoutDiff(changes),
  };
}

/** All versions, the newest first. */
export const listInstructions = (database: Database): Promise<InstructionsVersion[]> =>
  database.read("reviews", async (db) => {
    const versions = await versionsIn(db);
    return versions.kept.map((one) => described(versions, one)).reverse();
  });

/**
 * One version with its text, and how it differs from another one. Without a choice, that is the last
 * one before it whose text was kept.
 */
export const describeInstructions = (
  database: Database,
  { version, against }: { version: string; against?: string | undefined },
): Promise<InstructionsDetail> =>
  database.read("reviews", async (db) => {
    const versions = await versionsIn(db);
    const one = versions.kept.find((other) => other.version === version);
    if (!one) throw new NotFound("Auto review never used this version of its instructions.");
    const others = versions.kept.filter((other) => other.for === one.for && other !== one);
    const other = against
      ? others.find(({ version }) => version === against)
      : others.filter(({ parts, since }) => parts && since <= one.since).at(-1);
    const changes = changesFrom(other, one);
    return {
      ...described(versions, one),
      parts: one.parts ?? [],
      against: changes && { version: other!.version, since: other!.since, changes },
      others: others
        .filter(({ parts }) => parts)
        .map((other) => ({
          version: other.version,
          since: other.since,
          inUse: versions.isUsed(other),
        }))
        .reverse(),
    };
  });

/** What changed between two versions that two evaluations used. Null: nobody can say. */
export async function changesOfInstructions(
  db: Query,
  before: string,
  after: string,
): Promise<InstructionChange[] | null> {
  if (before === after) return [];
  const kept = await trialRows<Pick<Kept, "version" | "parts">>(
    db,
    "SELECT version,parts FROM instructions WHERE version=ANY($1)",
    [[before, after]],
  );
  const [old, now] = [before, after].map((v) => kept.find(({ version }) => version === v)?.parts);
  return old && now ? withoutDiff(changesBetween(old, now)) : null;
}

/** Every evaluation, the newest first, for whoever chooses one of them. */
export const evaluationRefs = (db: Query): Promise<EvaluationRef[]> =>
  trialRows<{ ref: EvaluationRef }>(
    db,
    `SELECT ${REFERENCE} AS ref FROM evaluations e ORDER BY e.created_at DESC,e.id`,
  ).then((rows) => rows.map(({ ref }) => refOf(ref)));
