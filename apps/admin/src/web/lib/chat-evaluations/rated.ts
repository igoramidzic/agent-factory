/** What the judge makes of what had to hold in a test chat. */

import { CircleCheckIcon, Clock3Icon, EyeIcon, ScanSearchIcon } from "lucide-react";
import type { Word } from "../words";
import type { Detail, Grade, LookMoment, Moment } from "./moments";
import { VERDICTS } from "./words";

export interface Rated {
  text: string;
  quality: string | null;
  guide: string | null;
  /** Null: the judge has not said yet. */
  verdict: Grade["verdict"] | null;
  word: Word;
  /** What it says, as far as it has. */
  because: string;
  quotes: string[];
  /** Once it is final, with what a person says to it. */
  grade: Grade | null;
}

const WAITS: Word = { label: "Waits", icon: Clock3Icon, tone: "quiet" };
const LOOKS: Word = { label: "Looks", icon: EyeIcon, tone: "busy" };
const AGAIN: Word = { label: "Looks again", icon: ScanSearchIcon, tone: "busy" };

/** What the judge makes of each requirement, also while it only looks. */
export function ratedOf({
  test,
  grades,
  moments,
  status,
}: Pick<Detail, "test" | "grades" | "moments" | "status">): Rated[] {
  const known = new Set(test.judged.map(({ text }) => text));
  const all = [
    ...test.judged,
    // The test chat asked for something else then.
    ...grades
      .filter(({ requirement }) => !known.has(requirement))
      .map(({ requirement, guide }) => ({ text: requirement, guide, quality: null })),
  ];
  return all
    .map((one): Rated => {
      const grade = grades.find(({ requirement }) => requirement === one.text) ?? null;
      if (grade) {
        const { verdict, ruling, because, quotes } = grade;
        const final = ruling ?? verdict;
        return { ...one, grade, verdict: final, word: VERDICTS[final], because, quotes };
      }
      return { ...one, grade: null, ...lookedAt(moments, one.text, status === "running") };
    })
    .filter(({ grade }) => grade || status === "running" || status === "queued");
}

/** One look that says it holds is enough. That it does not takes two. */
function lookedAt(
  moments: Moment[],
  requirement: string,
  running: boolean,
): Pick<Rated, "verdict" | "word" | "because" | "quotes"> {
  const looks = moments.filter(
    (one): one is LookMoment => one.kind === "look" && one.requirement === requirement,
  );
  const [first, second] = [
    looks.find(({ look }) => look === 1),
    looks.find(({ look }) => look === 2),
  ];
  const { because = "", quotes = [] } = first ?? {};
  const said = { because, quotes };
  if (!first || !running) return { verdict: null, word: WAITS, ...said };
  if (first.verdict === null) return { verdict: null, word: LOOKS, ...said };
  if (first.verdict === "missed" && !second?.verdict)
    return { verdict: null, word: AGAIN, ...said };
  const verdict =
    first.verdict !== "missed" || second?.verdict === "missed" ? first.verdict : "unclear";
  return { verdict, word: VERDICTS[verdict], ...said };
}

const KEPT: Word = { label: "The person kept to the brief", icon: CircleCheckIcon, tone: "good" };
/** Whether the person was played well, which the judge looks at before all else. Null: it did not say. */
export function characterOf({
  test,
  moments,
  status,
}: Pick<Detail, "test" | "moments" | "status">): { word: Word; because: string } | null {
  const known = new Set(test.judged.map(({ text }) => text));
  const look = moments.findLast(
    (one): one is LookMoment => one.kind === "look" && !known.has(one.requirement),
  );
  if (!look) return null;
  const { verdict, because } = look;
  if (verdict === null)
    return status === "running"
      ? { word: { ...LOOKS, label: "Did the person keep to the brief?" }, because }
      : null;
  if (verdict === "missed")
    return {
      word: { ...VERDICTS.missed, label: "The person did not keep to the brief" },
      because,
    };
  return { word: KEPT, because };
}

/** "5 hold, 1 does not, 1 not sure". */
export function tallyOf(requirements: Rated[]): string {
  const of = (which: Rated["verdict"]) =>
    requirements.filter(({ verdict }) => verdict === which).length;
  const [met, missed, unclear] = [of("met"), of("missed"), of("unclear")];
  return [
    `${met} ${met === 1 ? "holds" : "hold"}`,
    ...(missed ? [`${missed} ${missed === 1 ? "does" : "do"} not`] : []),
    ...(unclear ? [`${unclear} not sure`] : []),
  ].join(", ");
}
