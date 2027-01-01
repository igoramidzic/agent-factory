/** Whether an evaluation of the chats went well, as one of three marks. */

import type { ChatEvaluationRow } from "@af/admin-api";
import type { Json } from "../api";
import { count } from "../format";
import type { Tone } from "../words";

/** How much of the long chats has to be done right. They are meant to be hard, so not all of it. */
export const LONG_PASS = 80;
export const LONG_PARTLY = 50;

export type Mark = "pass" | "partly" | "fail";
export const MARKS: Record<Mark, { label: string; tone: Tone }> = {
  pass: { label: "Pass", tone: "good" },
  partly: { label: "Partly", tone: "warn" },
  fail: { label: "Fail", tone: "bad" },
};

export interface Marked {
  mark: Mark;
  /** Why, as a sentence. */
  why: string;
}
type Row = Pick<Json<ChatEvaluationRow>, "state" | "tries" | "short" | "long">;

/** Every short chat has to work, since each stands for something that the app can do. */
function shortMark({ tally, passed }: NonNullable<Row["short"]>): Marked | null {
  if (tally.broken)
    return {
      mark: "fail",
      why: `${count(tally.broken, "short chat")} ${tally.broken === 1 ? "is" : "are"} broken.`,
    };
  if (!passed) return null;
  return tally.unsteady
    ? {
        mark: "partly",
        why: `${count(tally.unsteady, "short chat")} did not work each time.`,
      }
    : {
        mark: "pass",
        why: `Every short chat ${tally.skipped ? "that can be held here " : ""}works.`,
      };
}

/** One that came to nothing could have gone either way, so all of them have to be there. */
function longMark({ tests, score }: NonNullable<Row["long"]>, tries: number): Marked | null {
  if (!score || score.tries.of < tests * tries) return null;
  // As it is shown, so that 80% is never called too little.
  const right = Math.round(score.right.value);
  const why = `${right}% of the long chats were done right.`;
  if (right >= LONG_PASS) return { mark: "pass", why };
  return { mark: right >= LONG_PARTLY ? "partly" : "fail", why };
}

const WORST: Mark[] = ["fail", "partly", "pass"];

/**
 * The worse of its two parts, so that neither hides the other. There is none while it goes on, and
 * where a part has no result, unless the other one failed.
 */
export function markOf({ state, tries, short, long }: Row): Marked | null {
  if (state !== "finished") return null;
  const parts = [...(short ? [shortMark(short)] : []), ...(long ? [longMark(long, tries)] : [])];
  const known = parts.filter((part) => part !== null);
  const mark = WORST.find((mark) => known.some((part) => part.mark === mark));
  if (!mark || (known.length < parts.length && mark !== "fail")) return null;
  return { mark, why: known.map(({ why }) => why).join(" ") };
}
