/** What the chats' evaluations are called, and what each takes in. */

import type { ChatEvaluation, ChatEvaluationRow } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import { count, formatNumber, listOf } from "../format";

type Named = Pick<ChatEvaluation, "name" | "kind" | "model" | "judge">;

/** The model that an evaluation is about. */
export const subjectOf = ({ kind, model, judge }: Omit<Named, "name">): string =>
  (kind === "judges" ? judge : model) ?? "";
/** An evaluation without a name of its own is called after its model. */
export const chatTitleOf = ({ name, ...rest }: Named): string => name || modelName(subjectOf(rest));

/** "57 short and 14 long chats". */
export function chatsOf({ short, long }: { short: number; long: number }): string {
  if (short && long) return `${formatNumber(short)} short and ${count(long, "long chat")}`;
  return long ? count(long, "long chat") : count(short, "short chat");
}

/** What it takes in: "Claude Opus 5.6, 57 short and 14 long chats, 3 tries each". */
export const chatSizeOf = (
  row: Pick<Json<ChatEvaluationRow>, "short" | "long" | "tries" | "trials"> & Named,
): string =>
  [
    // Else it is called like this already.
    ...(row.name ? [modelName(subjectOf(row))] : []),
    row.kind === "judges"
      ? count(row.trials.of / row.tries, "graded chat")
      : chatsOf({ short: row.short?.tests ?? 0, long: row.long?.tests ?? 0 }),
    ...(row.tries > 1 ? [`${row.tries} tries each`] : []),
  ].join(", ");

/** "The person is played by Claude Sonnet 5.6 and Claude Opus 5.6 grades." */
export const rolesText = ({ person, judge }: Pick<ChatEvaluation, "person" | "judge">): string =>
  person && judge
    ? person === judge
      ? `${modelName(person)} plays the person and grades`
      : listOf([`${modelName(person)} plays the person`, `${modelName(judge)} grades`])
    : "";
