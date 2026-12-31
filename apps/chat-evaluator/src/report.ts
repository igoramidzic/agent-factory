/** What came out of an evaluation, for a terminal. */

import type { ChatEvaluationDetail, ChatStanding, ChatStop } from "@af/admin-api";

/** Said of one, and of more. */
type Words = [one: string, more: string];
const SHORT: Record<ChatStanding, Words> = {
  works: ["works", "work"],
  unsteady: ["works, but not each time", "work, but not each time"],
  broken: ["is broken", "are broken"],
  open: ["is not over", "are not over"],
  skipped: ["needs what this machine lacks", "need what this machine lacks"],
  unknown: ["could not be held", "could not be held"],
};
const LONG: Record<ChatStanding, Words> = {
  ...SHORT,
  works: ["was done right", "were done right"],
  unsteady: ["was not done right each time", "were not done right each time"],
  broken: ["was not done right", "were not done right"],
};
const STOPPED: Record<ChatStop, string> = {
  person: "Somebody stopped it.",
  closed: "It ended early.",
  limit: "It ended early, because the account of a model’s provider has used up what it may.",
  key: "It ended early, because a model’s provider refused the key.",
};

const percent = (value: number) => `${Math.round(value)}%`;
const line = (text: string) => text.replace(/\s*\n\s*/g, " ");

export function report(evaluation: ChatEvaluationDetail): string {
  const { state, stopped } = evaluation;
  const early =
    state === "stopped" ? [`${STOPPED[stopped ?? "closed"]} The admin app can go on with it.`] : [];
  return ["", ...outcomeOf(evaluation), ...early].join("\n");
}

function outcomeOf(evaluation: ChatEvaluationDetail): string[] {
  const { model, judge, rows, tools, short, long, judged } = evaluation;
  const lines: string[] = [];
  if (judged) {
    const { pairs, good, bad, unclear } = judged;
    lines.push(
      `${judge} graded both chats right in ${pairs.count} of ${pairs.of} pairs.`,
      `It saw ${good.count} of ${good.of} that hold and ${bad.count} of ${bad.of} that do not, and left ${unclear} open.`,
    );
    for (const { id, good, bad } of judged.rows)
      for (const [side, tries, right] of [
        ["holds", good, "met"],
        ["does not hold", bad, "missed"],
      ] as const)
        for (const { verdict } of tries)
          if (verdict && verdict !== right) lines.push(`  ${id}, which ${side}: ${verdict}`);
    return lines;
  }

  for (const [names, isLong] of [
    [SHORT, false],
    [LONG, true],
  ] as const) {
    const mine = rows.filter((row) => row.long === isLong);
    if (!mine.length) continue;
    const parts = (Object.keys(names) as ChatStanding[]).flatMap((state) => {
      const count = mine.filter((row) => row.state === state).length;
      return count ? [`${count} ${names[state][count === 1 ? 0 : 1]}`] : [];
    });
    lines.push(`${isLong ? "Long" : "Short"} chats with ${model}: ${parts.join(", ")}`);
    for (const { id, state, newly, problem, tries } of mine) {
      if (state === "works" || state === "skipped" || state === "open") continue;
      const right = tries.filter((one) => one.right).length;
      const often = tries.length > 1 ? `, right ${right} of ${tries.length} times` : "";
      lines.push(
        `  ${id}: ${state}${often}${newly ? ", worked in the evaluation before" : ""}${problem ? `. ${line(problem)}` : ""}`,
      );
    }
  }
  const score = long?.score;
  if (score) {
    const { right, met, qualities, unclear } = score;
    lines.push(
      `Chats done right: ${percent(right.value)} (${percent(right.low)} to ${percent(right.high)}). Requirements met: ${met.count} of ${met.of}.`,
      ...qualities.map(({ name, count, of }) => `  ${name}: ${count} of ${of}`),
    );
    if (unclear)
      lines.push(
        `${unclear} could not be decided and wait for you in the admin app, under Grading.`,
      );
  }
  if (!short) return lines;

  const named = (state: (typeof tools)[number]["state"]) =>
    tools.filter((tool) => tool.state === state).map(({ tool }) => tool);
  for (const [text, found] of [
    ["Tools whose calls all failed", named("fails")],
    ["Tools that a test chat asked for and nobody called", named("unused")],
  ] as const)
    if (found.length) lines.push(`${text}: ${found.join(", ")}`);
  const asked = tools.length - named("left").length;
  lines.push(
    `${named("works").length} of the ${asked} tools that the agent was to use answered.`,
    ...(short.passed === null
      ? []
      : [short.passed ? "Everything that was tested works." : "Not everything works."]),
  );
  return lines;
}
