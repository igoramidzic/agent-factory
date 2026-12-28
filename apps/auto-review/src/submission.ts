import type { AgentTool } from "@af/core";

/** How many results a tool hands back for a correction before it takes what is right in one. */
const CORRECTIONS = 2;

/**
 * A tool that takes a result once nothing in it needs a correction. After a few of those it
 * takes the result as it is, and whatever is still wrong in it is left out.
 */
export function submission<Input>(
  definition: Pick<AgentTool<Input>, "name" | "description" | "schema">,
  problemsIn: (input: Input) => string[],
) {
  let corrections = 0;
  let taken: Input | undefined;
  const tool: AgentTool<Input> = {
    ...definition,
    run(input) {
      const problems = taken ? ["You have already sent it."] : problemsIn(input);
      if (problems.length && (taken || ++corrections <= CORRECTIONS))
        return Promise.resolve({
          content: `Not accepted. Correct this and send all of it again.\n${problems.join("\n")}`,
          isError: true,
        });
      taken = input;
      return Promise.resolve({ content: "Received." });
    },
  };
  return { tool, result: () => taken! };
}
