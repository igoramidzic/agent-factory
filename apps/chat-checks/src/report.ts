/** What came out of a run, for a terminal. */

import type { CellState, CheckRunDetail } from "@af/admin-api";

const STATES: Record<CellState, string> = {
  works: "work",
  unsteady: "work, but not each time",
  broken: "are broken",
  open: "are not over",
  skipped: "need what this machine lacks",
  unknown: "could not be held",
};

export function report({ models, rows, tools, passed }: CheckRunDetail): string {
  const lines = [""];
  for (const { model, tally } of models) {
    const parts = (Object.keys(STATES) as CellState[])
      .filter((state) => tally[state])
      .map((state) => `${tally[state]} ${STATES[state]}`);
    lines.push(`${model}: ${parts.join(", ")}`);
    for (const { id, cells } of rows)
      for (const { state, problem, newly, tries } of cells.filter((cell) => cell.model === model))
        if (state !== "works" && state !== "skipped" && state !== "open")
          lines.push(
            `  ${id}: ${state}${tries.length > 1 ? `, passed ${tries.filter(({ result }) => result === "passed").length} of ${tries.length} times` : ""}${newly ? ", worked in the run before" : ""}${problem ? `. ${problem.replace(/\s*\n\s*/g, " ")}` : ""}`,
          );
  }
  const names = (state: (typeof tools)[number]["state"]) =>
    tools.filter((tool) => tool.state === state).map(({ tool }) => tool);
  for (const [text, found] of [
    ["Tools whose calls all failed", names("fails")],
    ["Tools that a test chat asked for and nobody called", names("unused")],
  ] as const)
    if (found.length) lines.push(`${text}: ${found.join(", ")}`);
  const asked = tools.length - names("left").length;
  lines.push(
    `${names("works").length} of the ${asked} tools that the agent was to use answered.`,
    passed
      ? "Everything that was tested works."
      : passed === null
        ? "It ended early. The admin app can go on with it."
        : "Not everything works.",
  );
  return lines.join("\n");
}
