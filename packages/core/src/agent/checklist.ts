import type { ModelMessage } from "ai";
import { z } from "zod";
import { checklistDone, checklistLimits, type Checklist } from "../checklist-contract";
import { sensitive } from "../file-safety";
import type { AgentTool, ToolOutput } from "./loop";
import { section } from "./section";

export const checklistTool = "update_checklist";

/** The list the user sees beside the work. The service implements it. */
export interface ChecklistKeeper {
  /** This turn's list, when the turn starts again after a command. */
  current?: Checklist | undefined;
  /** What an earlier turn left open when it ended. */
  left?: Checklist | undefined;
  save: (checklist: Checklist) => Promise<void>;
}

export const checklistPolicy = section(
  "Checklist",
  "update_checklist shows the user a short list of the steps you will take, right under your work, and checks them off as you go. Use it when the work takes three or more distinct steps, such as a change you have to look into, make and check, or a message that asks for several things. Do without it for a question, one small change and anything done in a step or two.",
  "Send the first list in the same message as your first tool calls and before them, also before write_document. If you must look around before you know the rest, make that the first step and send a better list once you know.",
  `Write three to eight steps, at most ${checklistLimits.steps}, in the order you will do them. Each is an outcome the user would recognize, in about seven plain words or fewer, starting with a verb: no numbering, tool names, file lists or filler. List only what you can do here.`,
  "When a step is finished, call it again with steps null and the new count in done, in the same message as the first tool call of the next step and before it. It never has to be sent alone, and never counts against a tool that does: it may come beside a command or an edit. Count a step only once its work succeeded, and never several at the end. That message is usually the moment to tell the user, in text before the calls, what came of the step: the list alone does not say what you found or chose.",
  "Send the whole list again when the work changes, because of what you found or what the user wrote meanwhile. Keep the finished steps first, as they are. Then drop what no longer applies and put in what is new, where it belongs. Reword a step you could not do to say so.",
  "Leave the last step in progress when you write your answer: it is checked off with it, by the count you give after the answer. The user sees the list, so never repeat it in your notes or your answer.",
);

const text = ({ steps, done }: Checklist) =>
  JSON.stringify(
    steps.map((step, index) => ({
      step,
      status: index < done ? "completed" : index === done ? "in_progress" : "pending",
    })),
  );

/** Sent with the user's message, for a turn that no longer has the call that made the list. */
export function checklistContext({ current, left }: ChecklistKeeper) {
  if (current)
    return (
      "Your checklist for this request, as the user sees it (JSON). Go on from it and keep it current with update_checklist.\n" +
      text(current)
    );
  if (left && !checklistDone(left))
    return (
      "The checklist your previous turn ended with, for reference only (JSON). It is no longer shown as current. If the user wants that work continued, send a new list with what is left of it.\n" +
      text(left)
    );
  return undefined;
}

const input = z.strictObject({
  intro: z.string().nullable(),
  steps: z.array(z.string()).nullable(),
  done: z.int().nonnegative(),
});
type Input = z.infer<typeof input>;

/** A model that writes too much still gets its list shown. */
function oneLine(value: string, max: number) {
  const line = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .trim();
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line;
}

/** How many model steps may pass before the agent is reminded of a list it left as it was. */
const STALE_AFTER = 3;
const NOTICE = "Notice from the app, not from the user:";

/** One turn's list: the tool that changes it, and what the agent is told of it on the way. */
export function keepChecklist(keeper: ChecklistKeeper) {
  let { current } = keeper;
  /** One at a time: an update without steps builds on the list the one before it left. */
  let last: Promise<unknown> = Promise.resolve();
  /** What came of the calls shown while the model was still writing the rest of its message. */
  const early = new Map<string, Promise<ToolOutput>>();

  async function update({ intro, steps, done }: Input): Promise<ToolOutput> {
    const refuse = (content: string) => ({ content, isError: true });
    if (!steps && !current) return refuse("There is no list yet. Send its steps.");
    const written = steps?.map((step) => oneLine(step, checklistLimits.step)).filter(Boolean);
    const list = written ?? current!.steps;
    if (!list.length || list.length > checklistLimits.steps)
      return refuse(`Send between 1 and ${checklistLimits.steps} steps.`);
    if (done > list.length)
      return refuse(`The list has ${list.length} steps, so done cannot be ${done}.`);
    const lead = (intro && oneLine(intro, checklistLimits.intro)) || current?.intro;
    const next: Checklist = { ...(lead && { intro: lead }), steps: list, done };
    if (sensitive.test([lead, ...list].join("\n")))
      return refuse("Never put credentials in the list. It was not changed.");
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await keeper.save(next);
      current = next;
    }
    return {
      content: checklistDone(next)
        ? "The user sees every step checked off."
        : `The user sees it. In progress: step ${done + 1} of ${list.length}, ${JSON.stringify(list[done])}.`,
    };
  }

  const tool: AgentTool<Input> = {
    name: checklistTool,
    description:
      "Show or update the list of steps the user follows while you work. steps: the whole list in order, or null to keep it as it is. done: how many steps are finished, counted from the top. The next one is then in progress. intro: one short sentence to the user saying what you are about to do, shown above the steps. Send it with the first list and whenever the one shown no longer fits the steps, otherwise null. Send it together with other tool calls, first in the message, not on its own.",
    schema: input,
    run(input, toolCallId) {
      const shown = early.get(toolCallId);
      if (shown) return shown;
      const next = last.then(() => update(input));
      last = next.catch(() => {});
      return next;
    },
  };

  const open = () => (current && !checklistDone(current) ? current : undefined);
  return {
    tool,
    /**
     * Shows a list as soon as it is written. The same message may go on for long after it, with
     * a whole file or document. Were that message lost, the agent would send the list again.
     */
    onCall: async (toolCallId: string, name: string, written: unknown) => {
      const call = name === checklistTool && input.safeParse(written).data;
      if (!call) return;
      const shown = tool.run(call, toolCallId);
      early.set(toolCallId, shown);
      await shown;
    },
    /** What goes with a message that reached the agent while it works through a list. */
    onSteering() {
      const list = open();
      return list
        ? `\n\n${NOTICE} the message above arrived while you work through your checklist, which stands at ${text(list)}. If it changes the work, send the whole list again, before your next tool calls: change as little as it takes, drop a step only if the message takes it back or makes it pointless, and send a new intro if the old one no longer fits. If it changes nothing, keep the list.`
        : "";
    },
    /** Said once a list has not moved for a while, since the model may have forgotten it. */
    reminder(messages: readonly ModelMessage[]) {
      const list = open();
      if (!list) return undefined;
      let steps = 0;
      for (const { role, content } of messages.toReversed()) {
        if (role === "user" && typeof content === "string" && content.startsWith(NOTICE)) break;
        if (role !== "assistant") continue;
        if (
          typeof content !== "string" &&
          content.some((part) => part.type === "tool-call" && part.toolName === checklistTool)
        )
          break;
        steps++;
      }
      if (steps < STALE_AFTER) return undefined;
      return `${NOTICE} your checklist has not changed for a while. It still shows ${JSON.stringify(list.steps[list.done])} in progress. If that step is finished, call ${checklistTool} beside your next tool call, also when that one is a command or an edit. If it is not, go on. Do not mention this notice.`;
    },
    /**
     * Settles the list with the answer. `said`: how many steps the agent counts as finished, since
     * it may not have checked them off on the way. Without a count, the step an answer ends with
     * is done once the answer is. Any before it stay open.
     */
    async finish(said?: number) {
      const list = open();
      if (!list) return;
      const { length } = list.steps;
      const reached = list.done >= length - 1 ? length : list.done;
      const done = said === undefined ? reached : Math.min(Math.max(list.done, said), length);
      if (done === list.done) return;
      current = { ...list, done };
      await keeper.save(current);
    },
  };
}
