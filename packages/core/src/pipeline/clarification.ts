import type { Task } from "../domain";
import type { Question } from "../review/protocol";
import { pipelineStateSchema, type PipelineState } from "./state";

/** Older workers completed the task before asking these questions. */
export function recoveredClarification(
  task: Pick<Task, "status" | "result" | "state">,
  parsed?: PipelineState,
) {
  if (task.status !== "completed" || task.result?.kind !== "no_changes") return;
  const state = parsed ?? pipelineStateSchema.safeParse(task.state).data;
  return clarification(state?.author?.questions ?? [], false)?.question;
}

/** Only the prompts and labels are public. Keep their order identical across clients. */
export function clarificationPrompts(questions: readonly Question[]) {
  return questions
    .filter((q) => q.question.trim())
    .map((q) => ({
      question: q.question.trim(),
      options: q.options.map((label) => label.trim()).filter(Boolean),
    }));
}

/** Plain-text clients can answer several questions in a single reply. */
export function clarification(questions: readonly Question[], buttons = true) {
  const prompts = clarificationPrompts(questions);
  const first = prompts[0];
  if (!first) return null;
  if (buttons && prompts.length === 1) {
    return {
      question: first.question,
      options: first.options.map((label, i) => ({ id: String(i + 1), label })),
    };
  }
  return {
    question: prompts
      .map(({ question, options }) =>
        [`**${question}**`, options.map((label) => `- ${label}`).join("\n")]
          .filter(Boolean)
          .join("\n\n"),
      )
      .join("\n\n"),
    options: [],
  };
}
