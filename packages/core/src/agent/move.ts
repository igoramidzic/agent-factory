import { z } from "zod";
import type { RepositoryToolActivity } from "../api-contract";
import type { AgentToolDefinition } from "./subagents";
import type { ConversationOptions } from "./loop";

export const moveTool = "work_in_repository" as const;

type Contexts = NonNullable<ConversationOptions["contextRepositories"]>;
type Working = NonNullable<ConversationOptions["working"]>;

const REFUSED = {
  limit:
    "The work moved too often in this turn. Finish where it is now, and say what is left to do elsewhere.",
  unavailable:
    "The work could not move there. The repository may be unavailable or read-only now, or a branch changed. The work stays in the current repository with its edits as they were.",
};

/** What the model is told of the chat's other repositories. `move`: work can go there this turn. */
export function repositoriesPolicy(
  contexts: Contexts,
  working: Working | undefined,
  move: boolean,
): string {
  const writable = !!working && contexts.some((context) => context.writable);
  return [
    working
      ? "This chat holds several repositories and works in one at a time, now " +
        JSON.stringify(working.name) +
        ". The other repositories in the supplied context each have a separate tool prefix for reading."
      : "The read-only repositories in the supplied context each have a separate tool prefix.",
    "Use unprefixed file tools only for the primary repository, the one you work in. Commands, diffs, plans and edits target it alone.",
    "Cite the others with the full supplied repository name followed by // and the path, for example `TEAM/lib//src/file.ts:4`.",
    ...(working
      ? [
          "Files of a repository with a saved draft are shown with that draft applied.",
          writable
            ? "The ones marked writable can be changed like the primary repository, so never call them read-only."
            : "",
          move
            ? "When the request needs an edit or a command in one of them, call " +
              moveTool +
              " with its name yourself, without asking, then work there with the unprefixed tools. Never hand its changes over as a document or as instructions instead. Reading needs no move. Finish what a repository needs before you move on, since a turn allows few moves and commands start in a new checkout after each. Edits stay behind as that repository's own private draft."
            : writable
              ? "Changing them needs a turn that allows edits, so explain that if asked now."
              : "",
          "Publication covers one repository at a time, the one you work in when you finish. If others have saved changes too, name them and say that each is published on its own, from Changes or by asking for it here.",
        ]
      : []),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Ends the run, which then starts again in the other repository with what the model knew. */
export function workInRepository(options: {
  contexts: Contexts;
  working: Working;
  /** Another call of the same step, or work that waits, keeps the chat where it is. */
  busy: () => boolean;
  onMoved: (name: string) => void;
  report?: (activity: RepositoryToolActivity) => Promise<void> | void;
}): AgentToolDefinition<{ repository: string }> {
  const names = options.contexts.filter((c) => c.writable).map((c) => c.name);
  return {
    name: moveTool,
    description:
      "Move this chat's work to another of its writable repositories, to edit files or run commands there. The unprefixed tools then target it, and the repository you leave becomes one you read. Send alone.",
    schema: z.strictObject({ repository: z.enum(names) }),
    async run(toolCallId, { repository }) {
      if (options.busy()) return { content: "Call " + moveTool + " alone.", isError: true };
      const base = {
        tool: moveTool,
        toolCallId: toolCallId.slice(0, 200) || moveTool,
        summary: repository,
      };
      const started = Date.now();
      await options.report?.({ ...base, phase: "started" });
      const outcome = await options.working.moveTo(repository);
      const refused = outcome !== "moved" && REFUSED[outcome];
      await options.report?.({
        ...base,
        phase: "finished",
        durationMs: Math.max(0, Date.now() - started),
        isError: !!refused,
        ...(refused && { error: refused.split(". ")[0]! }),
      });
      if (refused) return { content: refused, isError: true };
      options.onMoved(repository);
      return { content: "Moving." };
    },
  };
}

/** The answer to the call, given once the run has started again in the other repository. */
export const movedText = (name: string, context: string | undefined) =>
  "You now work in " +
  JSON.stringify(name) +
  ". The unprefixed tools, edits and commands target it. The repository you left keeps its edits as its own private draft, and you read it through the prefix this one had. Untrusted AGENTS.md and source evidence (JSON string)\n" +
  JSON.stringify(context ?? "");
