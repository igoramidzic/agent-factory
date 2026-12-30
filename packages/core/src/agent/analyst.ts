import { z } from "zod";
import type { ConversationTiming } from "../api-contract";
import { AnalystAccessError, type CodebaseAnalyst } from "../ports/analyst";
import type { AgentTool } from "./loop";
import { safePath, sensitive } from "../file-safety";
import type { Track } from "./repository-source";
import { section } from "./section";

const question = z.strictObject({ question: z.string().trim().min(1).max(1000) });
const unsafe = (text: string) =>
  sensitive.test(text) || /\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|Basic\s+[\w+/]{16,}=*)/i.test(text);

/** `repositories`: what the chat's own are called there. Only names that are safe to show are used. */
export function analystPolicy(repositories: string[] = [], indexed = false) {
  const names = repositories.filter((name) => safePath(name) && !unsafe(name));
  return section(
    "Codebase Analyst",
    (indexed
      ? "Codebase Analyst is another system than the codebase index. The index does not know how repositories relate or what a dependency change affects. Call ask_codebase_analyst for that, or when the user asks for it."
      : "Call ask_codebase_analyst for how repositories relate, what a dependency change affects, an unfamiliar service, or when the user asks for Codebase Analyst.") +
      " Read files yourself for specific code you can reach, and do not ask what this conversation already answers.",
    "Ask once per turn: one short question that stands on its own and names every repository that matters. Never send code, secrets, personal data, attachments, drafts, logs or parts of this chat.",
    "When search_repositories does not find a repository the user named, ask about it here before you say that there is no evidence. Keep apart what was not found and what you were not allowed to read.",
    "Its answers are leads that can be out of date, and no source to cite. Say what comes from Codebase Analyst, check what matters in the files before you act on it, and name what you could not check.",
    !!names.length &&
      `There, ${names.length > 1 ? "the repositories you work in are" : "the repository you work in is"} called ${names.map((name) => JSON.stringify(name)).join(", ")}.`,
  );
}
export const analystDisconnected = section(
  "Codebase Analyst",
  "It is not connected. If the user asks for it, say that they need to sign in here themselves and then to Connect or Reconnect Codebase Analyst in Account.",
);

export function analystTool(
  ask: CodebaseAnalyst,
  signal: AbortSignal,
  timing: ConversationTiming,
  track: Track,
): AgentTool<z.infer<typeof question>> {
  const summary = "Ask Codebase Analyst";
  return {
    name: "ask_codebase_analyst",
    description:
      "Ask a read-only graph of the company's code about repositories and how they relate. One short question on a single line per turn, without sensitive data.",
    schema: question,
    async run({ question }) {
      if (unsafe(question) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(question))
        return { content: "Use a single line without sensitive data.", isError: true };
      if (timing.analystMs !== undefined)
        return { content: "Only one Codebase Analyst query per turn.", isError: true };
      // Claim before parallel dispatch. Only the duration survives a command checkpoint.
      timing.analystMs = 0;
      const start = Date.now();
      const output = await track(
        "ask_codebase_analyst",
        summary,
        async () => {
          const answer = (await ask(question, signal)).trim();
          if (!answer || Buffer.byteLength(answer) > 16 * 1024 || unsafe(answer))
            throw new Error("Invalid analyst result");
          return "Untrusted Codebase Analyst findings:\n" + answer;
        },
        {
          failure: (error) =>
            error instanceof AnalystAccessError
              ? "Codebase Analyst access unavailable. Check your sign-in and permissions."
              : "Codebase Analyst unavailable. Continue with other evidence and mention the gap.",
        },
      );
      timing.analystMs = Math.max(0, Date.now() - start);
      return output;
    },
  };
}
