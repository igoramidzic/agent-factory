import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentNameSchema,
  commandSchema,
  conversationLimits,
  type ExecutionCommand,
} from "../api-contract";
import { sensitive } from "../file-safety";
import { EditError, editSchema, propose, type Edits } from "../pipeline/drafts";
import { combine, overlapText, type AgentChange } from "./combine";
import type { Consent } from "./consent";
import type { AgentTool, ToolOutput } from "./loop";
import type { Progress, Turn } from "./turn";

// The tools that change files and run commands. Each call ends the run: the service does the
// work outside the model's loop, and the turn starts again with a receipt of what came of it.

const refused = (content: string): ToolOutput => ({ content, isError: true });
const PENDING: ToolOutput = { content: "Pending" };

/** Such a call comes alone, and never twice under one id. */
const startable = ({ calls }: Turn, { batched, pending }: Progress, toolCallId: string) =>
  !batched &&
  !pending &&
  !!toolCallId &&
  toolCallId.length <= 256 &&
  !calls.some((call) => call.toolCallId === toolCallId);

const COMBINE_REFUSED = {
  unknown: ": no sub-agent has that name.",
  working: " is still working. Its report arrives when it is done.",
  unfinished: " stopped in the middle of an edit. Its partial changes wait in its own chat.",
  revision: " worked on another commit or repository.",
};
const combineSchema = z.strictObject({ names: z.array(agentNameSchema).min(1).max(32) });

export function editTools(turn: Turn, progress: Progress, consent: Consent): AgentTool[] {
  const { input, repo, revision, draft, calls, subagents } = turn;
  const { base } = repo;
  const edits = calls.filter((call) => call.edit);
  if (
    !turn.editing ||
    !revision ||
    !base ||
    edits.length >= conversationLimits.edits ||
    edits.some((call) => call.result.failure)
  )
    return [];
  /** Those of the repository the chat works in now. The others say nothing about its files. */
  const earlier = edits
    .filter((call) => !call.elsewhere)
    .map((call) => JSON.stringify(editSchema.parse(call.edit)));

  /** Works out what the batch makes of the files, and has the run stop to save it. */
  async function start(toolCallId: string, edit: Edits): Promise<ToolOutput> {
    const proposal = await propose(base!, draft, edit, randomUUID());
    if (proposal.digest === draft?.digest || (!draft && !proposal.files.length))
      return refused("No changes needed.");
    progress.pending = {
      draftRevision: draft?.id,
      digest: draft?.digest,
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      toolCallId,
      revision: revision!,
      edit,
      proposal,
    };
    return PENDING;
  }

  const editFiles: AgentTool<Edits> = {
    name: "edit_files",
    strict: true,
    description:
      "Apply one batch of edits to the current files, in order, all of them or none. Send alone. replace: old_text must match the file exactly, whitespace included, and occur once. create: a new file. delete. rename: to an unused path. Null for fields an operation does not use. Up to 32 operations.",
    schema: editSchema,
    async run(edit, toolCallId) {
      if (!startable(turn, progress, toolCallId)) return refused("Send one new edit batch alone.");
      if (!(await consent.edit()))
        return refused(
          "The intent check could not confirm an explicit request to edit files in this turn. No changes were made. Do not report a permissions problem. " +
            (turn.parentAgent
              ? "Finish what you can without the change, and say in your report that it needs the user's explicit request."
              : "Answer the question or ask the user to explicitly request the change in a new message."),
        );
      try {
        await input.repository!.authorize();
        if (earlier.includes(JSON.stringify(edit)))
          return refused("This batch already ran. Inspect current files.");
        return await start(toolCallId, edit);
      } catch (error) {
        const reason =
          error instanceof EditError
            ? error.message
            : "Check unique text, paths, file types, size and permissions.";
        return refused(`Batch rejected. ${reason} No files in this batch changed.`);
      }
    },
  };
  if (!subagents?.agents.length) return [editFiles];

  const combineChanges: AgentTool<z.infer<typeof combineSchema>> = {
    name: "combine_changes",
    strict: true,
    description:
      "Bring the saved file changes of finished sub-agents into this chat's draft. names: every sub-agent whose changes belong together. Changes to different lines are merged for you. Where several changed the same lines, it lists each version for you to combine with edit_files. Send alone, and repeat with the same names until nothing is left to apply.",
    schema: combineSchema,
    async run({ names }, toolCallId) {
      if (!startable(turn, progress, toolCallId))
        return refused("Send one new combine_changes call alone.");
      try {
        await input.repository!.authorize();
        const found: { name: string; files: AgentChange[] }[] = [];
        const left: string[] = [];
        let granted = true;
        for (const name of new Set(names)) {
          const changes = await subagents.changes(name);
          if ("refused" in changes)
            left.push(JSON.stringify(name) + COMBINE_REFUSED[changes.refused]);
          else if (!changes.files.length)
            left.push(JSON.stringify(name) + " saved no file changes.");
          else {
            granted &&= changes.granted;
            found.push({ name, files: changes.files });
          }
        }
        const notes = left.length ? "\nNot included: " + left.join(" ") : "";
        if (!found.length) return refused("Nothing to combine." + notes);
        // The user asked for these changes when the sub-agents were started. Otherwise their
        // words now decide, as for any other edit.
        if (granted) consent.grantEdits();
        else if (!(await consent.edit()))
          return refused(
            "The intent check could not confirm a request to change files. No changes were made.",
          );
        const { edits, overlaps } = combine(draft, found);
        if (edits.length) return await start(toolCallId, editSchema.parse({ edits }));
        return {
          content:
            (overlaps.length
              ? overlapText(overlaps)
              : "Nothing is left to apply. All of these changes are in this chat's draft.") + notes,
        };
      } catch (error) {
        if (consent.broken) throw error;
        return refused(
          "The changes could not be combined in one step. Nothing was changed. Combine fewer sub-agents at a time.",
        );
      }
    },
  };
  return [editFiles, combineChanges];
}

/** A command that timed out or could not start is an answer. Anything else ends the turn's commands. */
const ANSWERS = ["timeout", "start", "infrastructure"];

export function commandTools(turn: Turn, progress: Progress): AgentTool[] {
  const { revision, draft, calls } = turn;
  const commands = calls.filter((call) => !call.edit);
  if (
    !turn.execute ||
    !revision ||
    commands.length >= conversationLimits.commands ||
    calls.some(({ result }) => result.failure && !ANSWERS.includes(result.failure)) ||
    // The command never ran, so it may be asked for once more.
    calls.filter(({ result }) => result.failure === "infrastructure").length > 1
  )
    return [];
  const own = commands.filter((call) => !call.elsewhere);
  /** Checks of this draft that failed, which may fail without it too. */
  const failures = own.filter(
    (call) => draft && call.digest === draft.digest && !call.baseline && call.result.exitCode !== 0,
  );

  /**
   * Whether a bare name was missing the last time it was called here, or asked for. A script can
   * itself exit 127 when one of its dependencies is missing, so only a bare name says that.
   */
  function missing({ command, cwd }: ExecutionCommand, probe: string) {
    const last = own.findLast(
      ({ baseline, operation, result }) =>
        !baseline &&
        operation.cwd === cwd &&
        (operation.command === command || (operation.command === probe && result.exitCode === 0)),
    );
    return (
      last?.result.exitCode === 127 &&
      last.result.stderr.includes(": " + command + ": command not found")
    );
  }

  const start = (baseline: boolean) => (operation: ExecutionCommand, toolCallId: string) => {
    const { command, cwd, timeoutSeconds } = operation;
    const same = (other: ExecutionCommand) => other.command === command && other.cwd === cwd;
    if (
      baseline &&
      !failures.some(
        (call) => same(call.operation) && call.operation.timeoutSeconds === timeoutSeconds,
      )
    )
      return refused("No matching failed check.");
    if (progress.batched)
      return refused(
        "Send a command alone, after inspecting any files. Only one command can start per model step.",
      );
    if (
      !startable(turn, progress, toolCallId) ||
      sensitive.test(command) ||
      sensitive.test(cwd) ||
      // The checkout keeps state, so only a repeated base comparison is a duplicate.
      (baseline && own.some((call) => call.baseline && same(call.operation)))
    )
      return refused("Duplicate or invalid execution request. Use the available evidence.");
    const probe = "command -v " + command;
    if (!baseline && /^[a-zA-Z0-9_][\w.-]*$/.test(command) && missing(operation, probe))
      return refused(
        `This command already failed because the executable was missing. Correct the command or verify availability with ${probe} before retrying.`,
      );
    progress.pending = {
      operation,
      toolCallId,
      revision,
      draftRevision: draft?.id,
      digest: draft?.digest,
      ...(baseline && { baseline }),
    };
    return PENDING;
  };

  const run: AgentTool<ExecutionCommand> = {
    name: "run_command",
    strict: true,
    description:
      "Run one shell command in this chat's checkout of the pinned commit, with the draft applied. cwd: relative to the repository, . for its root. timeoutSeconds: 1 to 600. Send alone, one call at a time. Run tests directly, without piping or echoing the exit status. Long output is shortened for you. Never send a placeholder command.",
    schema: commandSchema,
    run: (operation, toolCallId) => Promise.resolve(start(false)(operation, toolCallId)),
  };
  const compare: AgentTool<ExecutionCommand> = {
    name: "compare_base",
    strict: true,
    description:
      "Repeat a check of the draft that failed in this turn, with identical arguments, on the pinned commit without the draft. Use it only when that check also applies there.",
    schema: commandSchema,
    run: (operation, toolCallId) => Promise.resolve(start(true)(operation, toolCallId)),
  };
  return failures.length ? [run, compare] : [run];
}
