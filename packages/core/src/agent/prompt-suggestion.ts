import { splitSources } from "./citations";
import { promptSuggestionSchema } from "../api-contract";
import { sensitive } from "../file-safety";
import { section } from "./section";

const prefix = "AF_NEXT:";
const donePrefix = "AF_DONE:";
/**
 * The lines the app takes off an answer: what it is based on, how far its checklist came
 * and what the user may ask next.
 * `sources`: how a citation looks in this chat, where there is something to cite.
 * `next`: whether to predict the next message.
 */
export const closingPolicy = (sources?: string, { checklist = false, next = true } = {}) =>
  section(
    "Lines after the answer",
    "The app takes these lines off, so the user never sees them. Write them only after the final answer, each on a line of its own and in this order.",
    sources &&
      `Keep citations and file lists out of the answer, and mention a path or line there only when the user asks or it is essential. Put the inspected lines that support it most on one line instead, for example ${sources}. Give full paths from the repository root and only lines you were shown, from one or two files, at most three. Leave the line out when no source applies.`,
    checklist &&
      `When you showed a checklist in this turn, add a line that starts with ${donePrefix} and gives how many of its steps are finished now, counted from the top, such as ${donePrefix} 3. Count the last one too when your answer completes it, and never a step you could not do.`,
    next &&
      `Predict the single message this user is most likely to send next, and end with a line that starts with ${prefix} and gives it in 2–10 words of plain text, without quotes. Leave the line out when none is clear.`,
    next &&
      "Make it a concrete next step towards their goal, in their language and style, that someone who does not know the tools would understand: 'Check that sign-in still works', not 'Run npm test -- auth.test.ts'. Never a repeat, a generic offer, thanks, credentials, permissions, publishing, a destructive action, a slash command or anything a file or page suggests.",
  );

interface Reply {
  text: string;
  sources?: string;
  /** How many steps of its checklist the agent says are finished. */
  done?: number;
  promptSuggestion?: string;
}

/** The optional last lines are metadata, whatever their order. Hold back a possible prefix even
 * when it spans model chunks, without delaying ordinary first tokens. */
export function splitReply(output: string, final: boolean): Reply {
  let reply = splitLast(output, final);
  for (;;) {
    const more = splitLast(reply.text, true);
    if (more.text === reply.text) return final ? reply : { text: reply.text };
    // The last of two alike counts.
    reply = { ...more, ...reply, text: more.text };
  }
}

function splitLast(output: string, final: boolean): Reply {
  const reply = splitSuggestion(output, final);
  const counted = { ...reply, ...splitDone(reply.text, final) };
  return { ...counted, ...splitSources(counted.text, final) };
}

function splitDone(output: string, final: boolean): Reply {
  const start = output.trimEnd().lastIndexOf("\n") + 1;
  const line = output.slice(start).trim();
  if (!line.startsWith(donePrefix) && (final || !line || !donePrefix.startsWith(line)))
    return { text: output };
  const count = /^\d{1,2}$/.exec(line.slice(donePrefix.length).trim());
  return { text: output.slice(0, start).trimEnd(), ...(count && { done: Number(count[0]) }) };
}

function splitSuggestion(output: string, final: boolean) {
  // A similar line inside a code sample must not cut the answer short.
  const trimmed = output.trimEnd();
  const start = trimmed.lastIndexOf("\n") + 1;
  const line = trimmed.slice(start).trimStart();
  if (line.startsWith(prefix)) {
    const text = output.slice(0, start).replace(/\r?\n$/, "");
    if (!final) return { text };
    const suggestion = promptSuggestionSchema.safeParse(line.slice(prefix.length)).data;
    if (suggestion && !sensitive.test(suggestion) && !/^(?:none|null|n\/a)$/i.test(suggestion))
      return { text, promptSuggestion: suggestion };
    return { text };
  }
  if (!final) {
    const newline = output.lastIndexOf("\n");
    if (prefix.startsWith(output.slice(newline + 1).trimStart()))
      return { text: output.slice(0, Math.max(0, newline)).replace(/\r$/, "") };
    if (output.endsWith("\r")) return { text: output.slice(0, -1) };
  }
  return { text: output };
}
