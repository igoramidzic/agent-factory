import type { Question } from "../review/protocol";

/** A single choice can resume the task. For several questions, collect one written reply. */
export function clarification(questions: readonly Question[], buttons = true) {
  const prompts = questions
    .filter((q) => q.question.trim())
    .map((q) => ({
      question: q.question.trim(),
      options: q.options.map((label) => label.trim()).filter(Boolean),
    }));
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
