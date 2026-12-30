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
import { inFolder, locate } from "../pipeline/shared-checkout";
import type { ExecutionPlace, ExecutionReceipt } from "../ports/execution";
import { combine, overlapText, type Overlap } from "./combine";
import type { Consent } from "./consent";
import { errorOutput, type AgentTool, type ToolOutput } from "./loop";
import { noFolder, type OpenPlace } from "./repository";
import type { ChangesResult } from "./subagents";
import type { Progress, Turn } from "./turn";

// The tools that change files and run commands. Each call ends the run: the service does the
// work outside the model's loop, and the turn starts again with a receipt of what came of it.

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
/** What a sub-agent changed in one repository. */
type AgentChanges = Extract<ChangesResult, { repositories: unknown }>["repositories"][number];
const combineSchema = z.strictObject({ names: z.array(agentNameSchema).min(1).max(32) });

export function editTools(turn: Turn, progress: Progress, consent: Consent): AgentTool[] {
  const { places, several, calls, subagents } = turn;
  const edits = calls.filter((call) => call.edit);
  if (
    !turn.editing ||
    edits.length >= conversationLimits.edits ||
    edits.some((call) => call.result.failure)
  )
    return [];

  /** The repository of a batch, and the batch as that repository names its files. */
  function target({ edits }: Edits): { place: OpenPlace; edit: Edits } {
    let place: OpenPlace | undefined;
    const inside = (path: string) => {
      const at = locate(places, path);
      if (!at) throw new EditError(noFolder(places, path));
      if (place && place !== at.place)
        throw new EditError(
          `One batch changes one repository. Send the files in ${place.folder} and in ${at.place.folder} apart.`,
        );
      place = at.place;
      return at.path;
    };
    const edit = edits.map((edit) => ({
      ...edit,
      path: inside(edit.path),
      ...(edit.action === "rename" && edit.new_text && { new_text: inside(edit.new_text) }),
    }));
    if (place!.drafts?.recovery)
      throw new EditError(
        `An earlier edit in ${place!.folder} was interrupted. Ask the user to resume or discard it in Changes first.`,
      );
    return { place: place!, edit: { edits: edit } };
  }

  /** Works out what the batch makes of the files, and has the run stop to save it. */
  async function start(
    toolCallId: string,
    { place, edit }: ReturnType<typeof target>,
  ): Promise<ToolOutput> {
    const { id, folder, base, revision, drafts } = place;
    const draft = drafts?.current;
    const proposal = await propose(base!, draft, edit, randomUUID(), (path) =>
      inFolder(folder, path),
    );
    if (proposal.digest === draft?.digest || (!draft && !proposal.files.length))
      return errorOutput("No changes needed.");
    progress.pending = {
      draftRevision: draft?.id,
      digest: draft?.digest,
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      toolCallId,
      revision: revision!,
      edit,
      proposal,
      ...(several && { place: { repository: id!, folder } }),
    };
    return PENDING;
  }

  const editFiles: AgentTool<Edits> = {
    name: "edit_files",
    strict: true,
    description:
      "Apply one batch of edits to the current files, in order, all of them or none. Send alone. replace: old_text must match the file exactly, whitespace included, and occur once. create: a new file. delete. rename: to an unused path. Null for fields an operation does not use. Up to 32 operations." +
      (several ? " All of them in one repository." : ""),
    schema: editSchema,
    async run(edit, toolCallId) {
      if (!startable(turn, progress, toolCallId))
        return errorOutput("Send one new edit batch alone.");
      if (!(await consent.edit()))
        return errorOutput(
          "The intent check could not confirm an explicit request to edit files in this turn. No changes were made. Do not report a permissions problem. " +
            (turn.parentAgent
              ? "Finish what you can without the change, and say in your report that it needs the user's explicit request."
              : "Answer the question or ask the user to explicitly request the change in a new message."),
        );
      try {
        const batch = target(edit);
        await batch.place.repository.authorize();
        const same = JSON.stringify(batch.edit);
        if (
          edits.some(
            (call) =>
              call.place?.folder === (batch.place.folder || undefined) &&
              JSON.stringify(editSchema.parse(call.edit)) === same,
          )
        )
          return errorOutput("This batch already ran. Inspect current files.");
        return await start(toolCallId, batch);
      } catch (error) {
        const reason =
          error instanceof EditError
            ? error.message
            : "Check unique text, paths, file types, size and permissions.";
        return errorOutput(`Batch rejected. ${reason} No files in this batch changed.`);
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
        return errorOutput("Send one new combine_changes call alone.");
      try {
        await Promise.all(places.map(({ repository }) => repository.authorize()));
        const found: { name: string; repositories: AgentChanges[] }[] = [];
        const left: string[] = [];
        let granted = true;
        for (const name of new Set(names)) {
          const changes = await subagents.changes(name);
          if ("refused" in changes)
            left.push(JSON.stringify(name) + COMBINE_REFUSED[changes.refused]);
          else if (!changes.repositories.some(({ files }) => files.length))
            left.push(JSON.stringify(name) + " saved no file changes.");
          else {
            granted &&= changes.granted;
            found.push({ name, repositories: changes.repositories });
          }
        }
        const notes = left.length ? "\nNot included: " + left.join(" ") : "";
        if (!found.length) return errorOutput("Nothing to combine." + notes);
        // The user asked for these changes when the sub-agents were started. Otherwise their
        // words now decide, as for any other edit.
        if (granted) consent.grantEdits();
        else if (!(await consent.edit()))
          return errorOutput(
            "The intent check could not confirm a request to change files. No changes were made.",
          );
        const overlaps: Overlap[] = [];
        let interrupted = "";
        // One repository a call. The model calls again until none has anything left.
        for (const place of places) {
          const { folder, id, drafts } = place;
          const there = found.flatMap(({ name, repositories }) =>
            repositories.flatMap(({ repository, files }) =>
              files.length && (!several || repository === id) ? [{ name, files }] : [],
            ),
          );
          const combined = combine(drafts?.current, there);
          if (combined.edits.length && drafts?.recovery) {
            interrupted += `\nThe changes in ${folder || "this repository"} wait: an earlier edit there was interrupted. Ask the user to resume or discard it in Changes first.`;
            continue;
          }
          if (combined.edits.length)
            return await start(toolCallId, {
              place,
              edit: editSchema.parse({ edits: combined.edits }),
            });
          overlaps.push(
            ...combined.overlaps.map((one) => ({ ...one, path: inFolder(folder, one.path) })),
          );
        }
        const done = interrupted
          ? "Nothing else is left to apply."
          : "Nothing is left to apply. All of these changes are in this chat's draft.";
        return {
          content: (overlaps.length ? overlapText(overlaps) : done) + interrupted + notes,
        };
      } catch (error) {
        if (consent.broken) throw error;
        return errorOutput(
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
  const { input, places, several, revision, drafted, calls } = turn;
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
  const home = places.find(({ repository }) => repository === input.repository)!;
  const inBox = several
    ? places.map(({ id, folder, drafts }) => ({
        id: id!,
        folder,
        ...(drafts?.current && {
          draft: { id: drafts.current.id, digest: drafts.current.digest },
        }),
      }))
    : undefined;
  /** Which draft lies over each repository. Their order in a receipt is the same. */
  const overlaid = (repositories: ExecutionPlace["repositories"] = []) =>
    repositories.map(({ id, draft }) => id + (draft?.id ?? "")).join();
  const ranOnThis = ({ digest, place }: ExecutionReceipt) =>
    several
      ? overlaid(place?.repositories) === overlaid(inBox)
      : digest === home.drafts?.current?.digest;
  /** Checks of the draft that failed, which may fail without it too. */
  const failures = commands.filter(
    (call) => drafted.length && ranOnThis(call) && !call.baseline && call.result.exitCode !== 0,
  );

  /**
   * Whether a bare name was missing the last time it was called here, or asked for. A script can
   * itself exit 127 when one of its dependencies is missing, so only a bare name says that.
   */
  function missing({ command, cwd }: ExecutionCommand, probe: string) {
    const last = commands.findLast(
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
      return errorOutput("No matching failed check.");
    if (progress.batched)
      return errorOutput(
        "Send a command alone, after inspecting any files. Only one command can start per model step.",
      );
    if (
      !startable(turn, progress, toolCallId) ||
      sensitive.test(command) ||
      sensitive.test(cwd) ||
      // The checkout keeps state, so only a repeated base comparison is a duplicate.
      (baseline && commands.some((call) => call.baseline && same(call.operation)))
    )
      return errorOutput("Duplicate or invalid execution request. Use the available evidence.");
    const at = several ? locate(places, cwd)?.place : home;
    if (!at && cwd !== ".") return errorOutput(noFolder(places, cwd));
    const place = at ?? home;
    const draft = place.drafts?.current;
    const probe = "command -v " + command;
    if (!baseline && /^[a-zA-Z0-9_][\w.-]*$/.test(command) && missing(operation, probe))
      return errorOutput(
        `This command already failed because the executable was missing. Correct the command or verify availability with ${probe} before retrying.`,
      );
    progress.pending = {
      operation,
      toolCallId,
      revision: place.revision!,
      draftRevision: draft?.id,
      digest: draft?.digest,
      ...(baseline && { baseline }),
      ...(inBox && {
        place: { repository: place.id!, folder: at?.folder ?? "", repositories: inBox },
      }),
    };
    return PENDING;
  };

  const run: AgentTool<ExecutionCommand> = {
    name: "run_command",
    strict: true,
    description:
      (several
        ? `Run one shell command in this chat's checkout of its repositories, with the drafts applied. cwd: the folder of a repository or one inside it, such as ${home.folder}, or . for the folder that holds them all, where only what is inside a repository is saved. timeoutSeconds`
        : "Run one shell command in this chat's checkout of the pinned commit, with the draft applied. cwd: relative to the repository, . for its root. timeoutSeconds") +
      ": 1 to 600. Send alone, one call at a time. Run tests directly, without piping or echoing the exit status. Long output is shortened for you. Never send a placeholder command.",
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
