import { z } from "zod";
import { reported, type Report } from "./activity";
import type { AgentTool, ConversationOptions } from "./loop";
import { evidence, joined, section } from "./section";

export const moveTool = "work_in_repository" as const;

type Contexts = NonNullable<ConversationOptions["contextRepositories"]>;

/** Whether work can move there, be it only to run something. */
export const takesWork = ({ writable, runs }: Contexts[number]) => !!writable || !!runs;

const REFUSED = {
  limit:
    "The work moved too often in this turn. Finish where it is now, and say what is left to do elsewhere.",
  unavailable:
    "The work could not move there. The repository may be unavailable now. The work stays in the current repository with its edits as they were.",
};

/**
 * What the model is told of a chat with several repositories. `moves`: work can go to another
 * one in this chat. `now`: also in this turn.
 */
export function repositoriesPolicy(
  contexts: Contexts,
  { moves, now }: Record<"moves" | "now", boolean>,
) {
  const writable = moves && contexts.some((context) => context.writable);
  const runs = moves && contexts.some((context) => context.runs && !context.writable);
  return section(
    "Several repositories",
    "This chat holds several repositories and works in one at a time. Commands, diffs and edits go to that one. The reading tools reach the others by their exact name.",
    "They are equals. None is the main one, the user did not choose where you are now, and it says nothing about what they mean. Work out from the request, the conversation and the code which of them it is about. When it fits several, such as a question about the tests, cover each of them.",
    "Cite a file of another repository with its full name, // and the path, such as `TEAM/lib//src/file.ts:4`.",
    moves && "Files of a repository with a saved draft are shown with that draft applied.",
    writable &&
      "The ones marked writable can be changed like the one you work in, so never call them read-only.",
    runs &&
      'In the ones marked "commands only" you can run commands and tests like here, and change no files.',
    now
      ? `When the request needs an edit or a command in one of them, call ${moveTool} with its name yourself, without asking. Reading needs no move. Never hand its changes over as a document or as instructions instead.`
      : (writable || runs) &&
          "Changing them or running commands there needs a turn that allows it, so explain that if asked now.",
    now &&
      "Finish what a repository needs before you move on: a turn allows few moves, and commands start in a new checkout after each. Edits stay behind as that repository's own private draft.",
    moves &&
      "Each repository is published on its own, and only the one you work in when you finish. If others have saved changes too, name them and say that each is published from Changes or by asking for it here.",
  );
}

/** Ends the run, which then starts again in the other repository with what the model knew. */
export function workInRepository(options: {
  contexts: Contexts;
  moveTo: NonNullable<ConversationOptions["moveTo"]>;
  /** Another call of the same step, or work that waits, keeps the chat where it is. */
  busy: () => boolean;
  onMoved: (name: string) => void;
  report?: Report;
}): AgentTool<{ repository: string }> {
  const names = options.contexts.filter(takesWork).map((c) => c.name);
  return {
    name: moveTool,
    description:
      "Move this chat's work to another of its repositories, to edit files or run commands there. Send alone.",
    schema: z.strictObject({ repository: z.enum(names) }),
    async run({ repository }, toolCallId) {
      if (options.busy()) return { content: "Call " + moveTool + " alone.", isError: true };
      return reported(
        options.report,
        { tool: moveTool, toolCallId, summary: repository },
        async () => {
          const outcome = await options.moveTo(repository);
          if (outcome !== "moved") return { content: REFUSED[outcome], isError: true };
          options.onMoved(repository);
          return { content: "Moving." };
        },
        REFUSED.unavailable,
      );
    },
  };
}

/** The answer to the call, once the run has started again there. `facts` are those of the new place. */
export const movedText = (facts: string, context: string) =>
  "Moved. Edits, commands and reading with repository null now go to the repository named here. The one you left keeps its edits as its own private draft, and you read it by its name.\n\n" +
  joined(facts, evidence("AGENTS.md and source", context));
