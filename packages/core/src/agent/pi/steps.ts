import {
  runAgentLoop,
  type AgentLoopConfig,
  type AgentTool as PiTool,
} from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { ToolModelMessage } from "ai";
import type { AgentContext } from "../../api-contract";
import { ContextOverflow, descriptor, unusable, type request, type UNUSABLE } from "./model";

type Response = Awaited<ReturnType<typeof request>>;
type FinishTurn = NonNullable<AgentLoopConfig["finishTurn"]>;
type ToolResults = Parameters<FinishTurn>[0]["toolResults"];

/** Cut-off or unreadable steps in one run before it stops trying. */
export const MAX_DISCARDED = 3;

/** What the calls of a step gave, as the model reads it. */
export const toolMessage = (results: ToolResults): ToolModelMessage => ({
  role: "tool",
  content: results.map((t) => ({
    type: "tool-result",
    toolCallId: t.toolCallId,
    toolName: t.toolName,
    output: { type: t.isError ? "error-text" : "text", value: contentText(t.content) },
  })),
});

/** Sends requests that grow from step to step, and learns from each how large they really are. */
export class SizedRequests {
  /** The provider's count of a request, for each token estimated. Code holds more than prose. */
  density = 1;

  /** `fit` makes room by the density. A word instead of a response says why it cannot be used. */
  async send(
    fit: () => AgentContext | Promise<AgentContext>,
    request: (context: AgentContext) => Promise<Response>,
  ): Promise<Response | keyof typeof UNUSABLE> {
    for (;;) {
      const context = await fit();
      try {
        const response = await request(context);
        const { usage } = await response.result();
        this.density = Math.max(1, (this.density * (usage.input + usage.cacheRead)) / context.used);
        return response;
      } catch (error) {
        const code = unusable(error);
        if (code) return code;
        if (!(error instanceof ContextOverflow) || context.used >= context.limit) throw error;
        // It held more than estimated. Counted as full, it goes again without its oldest results.
        this.density *= context.limit / context.used;
      }
    }
  }
}

/**
 * Pi carries out the calls of each step and asks for the next one, until `finishTurn` ends the
 * run. A step without a response is taken again.
 */
export const runSteps = ({
  prompt,
  tools,
  finishTurn,
  onEvent = () => {},
  signal,
  step,
}: {
  prompt: string;
  tools: PiTool[];
  finishTurn: FinishTurn;
  onEvent?: () => void;
  signal: AbortSignal;
  step: () => Promise<Response | undefined>;
}) =>
  runAgentLoop(
    [{ role: "user", content: prompt, timestamp: Date.now() }],
    { messages: [], tools },
    { model: descriptor, convertToLlm: () => [], toolExecution: "parallel", finishTurn },
    onEvent,
    signal,
    async () => {
      for (;;) {
        const response = await step();
        if (response) return response;
      }
    },
  );
