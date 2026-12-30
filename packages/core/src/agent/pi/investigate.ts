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
import { request, UNUSABLE } from "./model";
import { MAX_DISCARDED, runSteps, SizedRequests, toolMessage } from "./steps";
import { declareTool, inputOf } from "./tools";

const STEPS = 48;
/** What the model can do instead of a step whose tool calls cannot be run. */
const INSTEAD: Record<keyof typeof UNUSABLE, string> = {
  malformed_tool_call: "Send it again.",
  unexpected_tool_call: "Send it again.",
  // A large change has more files than that, and a model may want to open all of them at once.
  too_many_tool_calls: "Start with what tells you most, and read on after that.",
};
const lastStep = (submit: string) =>
  `Nothing more can be read. Call ${submit} now with what you were able to check.`;

/**
 * What a model gets in `investigate` besides the words of its caller: the tools as it sees them, and
 * how far it can go. It is for those who have to tell one version of all that from another.
 */
export const investigation = (submits: Pick<AgentTool, "name" | "description" | "schema">[]) => ({
  steps: STEPS,
  lastStep: submits.map(({ name }) => lastStep(name)).join("\n"),
  tools: [
    ...Object.entries(readers).map(([name, reader]) => ({ name, ...reader })),
    ...submits,
  ].map(({ name, description, schema }) => ({ name, description, input: inputOf(schema) })),
});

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
  const handIn: AgentTool = {
    ...submit,
    async run(result, toolCallId) {
      const output = await submit.run(result, toolCallId);
      if (!output.isError) done = true;
      return output;
    },
  };
  const tools = [...repo.tools.filter(({ name }) => name in readers), handIn].map((tool) =>
    declareTool(declarations, tool),
  );
  const ending: ToolSet = { [submit.name]: declarations[submit.name]! };
  const options: ModelStepOptions = { model, effort: input.effort, signal };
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
  const requests = new SizedRequests();

  /** One step of the model. Undefined: its output could not be used, and it was told why. */
  async function step() {
    signal.throwIfAborted();
    if (++steps > STEPS)
      throw new AgentError("max_turns", "The review took too many steps.", "incomplete_answer");
    const last = steps === STEPS || repo.exhausted();
    const available = last ? ending : declarations;
    const instructions = last ? `${system}\n\n${lastStep(submit.name)}` : system;
    const fit = () => {
      const context = makeRoom(messages, () =>
        estimateContext(options, instructions, available, messages, requests.density),
      );
      if (context.used > context.limit)
        throw new AgentError(
          "no_result",
          "The change is too large for the model.",
          "context_limit",
        );
      return context;
    };
    const before = messages.length;
    const discard = (code: AgentError["diagnostic"], why: string) => {
      messages.length = before;
      if (++discarded > MAX_DISCARDED)
        throw new AgentError("no_result", "The model could not finish a step.", code);
      messages.push({ role: "user", content: `${STEP_DISCARDED} ${why}` });
      return undefined;
    };
    const response = await requests.send(fit, (context) =>
      request(options, instructions, messages, usage, outputRoom(context), available),
    );
    if (typeof response === "string")
      return discard(response, `${UNUSABLE[response]} ${INSTEAD[response]}`);
    const { stopReason } = await response.result();
    if (stopReason === "length")
      return discard("output_limit", "it reached the output limit. Be brief and go on.");
    if (stopReason !== "toolUse")
      return discard(
        "incomplete_answer",
        `it ended without a result. Call ${submit.name} with yours, or read on.`,
      );
    return response;
  }

  await runSteps({
    prompt: input.prompt,
    tools,
    signal,
    step,
    finishTurn({ toolResults }) {
      messages.push(toolMessage(toolResults));
      return done ? { action: "end" } : undefined;
    },
  });
  signal.throwIfAborted();
  if (!done) throw new AgentError("no_result", "The review has no result.", "incomplete_answer");
}
