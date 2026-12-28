import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import { FILES_ONLY } from "../../chat";
import type { Effort } from "../../ports/model";
import { RepositoryError, type RepositoryAccess } from "../../ports/repository";
import {
  AgentError,
  STEP_DISCARDED,
  type AgentTool,
  type ModelStepOptions,
  type ModelUsage,
} from "../loop";
import { repositoryTools } from "../repository";
import { readers } from "../repository-source";
import { joined } from "../section";
import { estimateContext, makeRoom, outputRoom } from "./context";
import { ContextOverflow, descriptor, MAX_TOOL_CALLS, request } from "./model";
import { declareTool, result } from "./tools";

const STEPS = 48;
/** Cut-off or unreadable steps before it stops trying. */
const MAX_DISCARDED = 3;
/** Steps whose tool calls cannot be run, and what the model is told of them. */
const UNUSABLE = {
  malformed_tool_call: "its tool call could not be read. Send it again.",
  unexpected_tool_call: "its tool call could not be read. Send it again.",
  // A large change has more files than that, and a model may want to open all of them at once.
  too_many_tool_calls: `it called more than ${MAX_TOOL_CALLS} tools at once. Start with what tells you most, and read on after that.`,
};

/**
 * Has a model read a repository until it hands in its result with `submit`, the only tool that
 * does more than read. A result that the tool returns as an error goes back to the model.
 */
export async function investigate(input: {
  model: LanguageModel;
  effort?: Effort;
  signal: AbortSignal;
  system: string;
  prompt: string;
  repository: RepositoryAccess;
  submit: AgentTool;
  usage: ModelUsage;
}): Promise<void> {
  const { model, signal, system, repository, submit, usage } = input;
  const repo = await repositoryTools(
    {
      model,
      signal,
      repository,
      history: [],
      // Its files are not picked by the words of a prompt.
      prompt: FILES_ONLY,
      onText: () => Promise.resolve(),
    },
    () => {},
  );
  if (!repo.revision) throw new RepositoryError(repo.failure ?? "unavailable");

  let done = false;
  const declarations: ToolSet = Object.create(null) as ToolSet;
  const tools = [...repo.tools.filter(({ name }) => name in readers), submit].map(
    (definition: AgentTool) =>
      declareTool(declarations, definition, async (toolCallId, args) => {
        const output = await definition.run(definition.schema.parse(args), toolCallId);
        if (definition === submit && !output.isError) done = true;
        return result(output.content, output.isError);
      }),
  );
  const ending: ToolSet = { [submit.name]: declarations[submit.name]! };
  const options: ModelStepOptions = { model, system, effort: input.effort, signal };
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: joined(
        input.prompt,
        "The repository's own instructions and some of its files\n" + repo.context,
      ),
    },
  ];

  let steps = 0;
  let discarded = 0;
  /** The provider's count of a request, for each token estimated. Code holds more than prose. */
  let density = 1;

  /** One step of the model. Undefined: its output could not be used, and it was told why. */
  async function step() {
    signal.throwIfAborted();
    if (++steps > STEPS)
      throw new AgentError("max_turns", "The review took too many steps.", "incomplete_answer");
    const last = steps === STEPS || repo.exhausted();
    const available = last ? ending : declarations;
    const instructions = last
      ? `${system}\n\nNothing more can be read. Call ${submit.name} now with what you were able to check.`
      : system;
    const fit = () => {
      const context = makeRoom(messages, () =>
        estimateContext({ ...options, system: instructions }, available, messages, density),
      );
      if (context.used > context.limit)
        throw new AgentError(
          "no_result",
          "The change is too large for the model.",
          "context_limit",
        );
      return context;
    };
    let context = fit();
    const before = messages.length;
    const send = (): ReturnType<typeof request> =>
      request(options, instructions, messages, usage, outputRoom(context), available).catch(
        (error: unknown) => {
          if (!(error instanceof ContextOverflow) || context.used >= context.limit) throw error;
          // It held more than estimated. Counted as full, it goes again without its oldest results.
          density *= context.limit / context.used;
          context = fit();
          return send();
        },
      );
    const discard = (code: AgentError["diagnostic"], why: string) => {
      messages.length = before;
      if (++discarded > MAX_DISCARDED)
        throw new AgentError("no_result", "The model could not finish a step.", code);
      messages.push({ role: "user", content: `${STEP_DISCARDED} ${why}` });
      return undefined;
    };
    const response = await send().catch((error: unknown) => {
      const code = error instanceof AgentError ? error.diagnostic : undefined;
      if (code && code in UNUSABLE) return code as keyof typeof UNUSABLE;
      throw error;
    });
    if (typeof response === "string") return discard(response, UNUSABLE[response]);
    const { stopReason, usage: counted } = await response.result();
    density = Math.max(1, (density * (counted.input + counted.cacheRead)) / context.used);
    if (stopReason === "length")
      return discard("output_limit", "it reached the output limit. Be brief and go on.");
    if (stopReason !== "toolUse")
      return discard(
        "incomplete_answer",
        `it ended without a result. Call ${submit.name} with yours, or read on.`,
      );
    return response;
  }

  await runAgentLoop(
    [{ role: "user", content: input.prompt, timestamp: Date.now() }],
    { messages: [], tools },
    {
      model: descriptor,
      convertToLlm: () => [],
      toolExecution: "parallel",
      finishTurn({ toolResults }) {
        messages.push({
          role: "tool",
          content: toolResults.map((t) => ({
            type: "tool-result",
            toolCallId: t.toolCallId,
            toolName: t.toolName,
            output: { type: t.isError ? "error-text" : "text", value: contentText(t.content) },
          })),
        });
        return done ? { action: "end" } : undefined;
      },
    },
    () => {},
    signal,
    async () => {
      for (;;) {
        const response = await step();
        if (response) return response;
      }
    },
  );
  signal.throwIfAborted();
  if (!done) throw new AgentError("no_result", "The review has no result.", "incomplete_answer");
}
