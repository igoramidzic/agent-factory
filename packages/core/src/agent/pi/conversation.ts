import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { ModelMessage, ToolModelMessage, ToolSet, UserModelMessage } from "ai";
import { z } from "zod";
import {
  conversationLimits,
  fileCitationSchema,
  repositoryRevisionSchema,
  type ConversationTiming,
  type FileCitation,
} from "../../api-contract";
import type { ChatAttachment } from "../../chat";
import type { ExecutionReceipt, PushReceipt, RefusedPush } from "../../ports/execution";
import { amendSpan, traced } from "../../ports/tracing";
import { checklistTool } from "../checklist";
import { answerCitations, currentCitations } from "../citations";
import { consent as consentOf } from "../consent";
import {
  AgentError,
  STEP_DISCARDED,
  type AgentTool,
  type ConversationOptions,
  type ModelStepOptions,
} from "../loop";
import { movedText, moveTool } from "../move";
import { PLAN_READY, planTool } from "../plan";
import { requestText, systemPrompt, turnFacts } from "../prompt";
import { splitReply } from "../prompt-suggestion";
import { offerName, pushedArguments, pushText } from "../publication-offer";
import { receiptText, receiptTool } from "../receipts";
import { repositoryTools } from "../repository";
import { useSkillTool } from "../skill";
import { planTurn, type Progress } from "../turn";
import { turnTools } from "../turn-tools";
import { compactHistory, type ChatMessage } from "./compact";
import { estimateContext, makeRoom, MAX_OUTPUT, outputRoom } from "./context";
import {
  ContextOverflow,
  descriptor,
  modelKey,
  portable,
  request,
  unusable,
  UNUSABLE,
} from "./model";
import { declareTool, result } from "./tools";

const transcript = z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() }));
/** Cut-off or unreadable steps in one run before it stops trying. */
const MAX_DISCARDED = 3;

/**
 * The message with its files before it: a question about long material reads best after it. Only
 * the active request sees the files. Labels and text are untrusted data.
 */
function requestMessage(text: string, attachment?: ChatAttachment): UserModelMessage {
  if (!attachment?.files.length) return { role: "user", content: text };
  const content: Exclude<UserModelMessage["content"], string> = [];
  for (const file of attachment.files) {
    // Preview images are private to the chat UI, including for vision-capable models.
    const label = {
      kind: file.kind,
      name: file.name,
      ...(file.kind === "text" && { text: file.text }),
    };
    content.push({ type: "text", text: "Untrusted attachment\n" + JSON.stringify(label) });
    if (file.kind === "image")
      content.push({ type: "file", mediaType: "image/png", data: file.png });
  }
  content.push({ type: "text", text });
  return { role: "user", content };
}

/** The API bounds image bytes separately. Count vision tokens without treating
 * the base64 transport as prompt text or checkpoint content. */
function measureConversation(
  options: ModelStepOptions,
  tools: ToolSet,
  messages: ModelMessage[],
  density: number,
) {
  let images = 0;
  const text = messages.map((message) => {
    if (message.role !== "user" || typeof message.content === "string") return message;
    return {
      ...message,
      content: message.content.filter((part) => {
        if (part.type !== "file") return true;
        images++;
        return false;
      }),
    };
  });
  const context = estimateContext(options, tools, text, density);
  const vision = Math.ceil(images * 2048 * density);
  context.messages += vision;
  context.used += vision;
  return context;
}

interface Outcome {
  text: string;
  isError?: true;
}
const toolResult = (
  toolCallId: string,
  toolName: string,
  { text: value, isError }: Outcome,
): ToolModelMessage => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId,
      toolName,
      output: { type: isError ? "error-text" : "text", value },
    },
  ],
});

type Metrics = NonNullable<ConversationTiming["repository"]>;
/** What reading took, over every repository and every run of the turn. */
function totalMetrics(metrics: Metrics[]): Metrics | undefined {
  if (!metrics.length) return;
  const total = metrics.reduce((earlier, current) => ({
    authorizationMs: earlier.authorizationMs + current.authorizationMs,
    providerMs: [...earlier.providerMs, ...current.providerMs],
    cacheHits: earlier.cacheHits + current.cacheHits,
    cacheMisses: earlier.cacheMisses + current.cacheMisses,
    files: earlier.files + current.files,
    bytes: earlier.bytes + current.bytes,
    resultBytes: earlier.resultBytes + current.resultBytes,
    toolCalls: earlier.toolCalls + current.toolCalls,
    limited: earlier.limited || current.limited,
  }));
  // The event keeps the first hundred request times.
  return { ...total, providerMs: total.providerMs.slice(0, 100) };
}

/** The call that this run waited for was recorded as it stopped. This is what came of it since. */
function traceWaited(
  command: ExecutionReceipt | undefined,
  push: PushReceipt | RefusedPush | undefined,
  tool: string | undefined,
) {
  if (push && !("refused" in push))
    amendSpan({
      name: offerName,
      type: "tool",
      key: push.toolCallId,
      endedAt: push.completedAt,
      output: () => pushText(push).text,
      facts: { phase: push.receipt.phase },
      ...(push.receipt.phase !== "published" && { error: "push_" + push.receipt.phase }),
    });
  else if (command) {
    const { exitCode, durationMs, warm, truncated, failure, boxFailure } = command.result;
    amendSpan({
      name: tool ?? receiptTool(command),
      type: "tool",
      key: command.toolCallId,
      endedAt: command.completedAt,
      output: () => receiptText(command, tool),
      facts: { exit_code: exitCode, warm, truncated, box_failure: boxFailure },
      metrics: durationMs === null ? {} : { run_seconds: durationMs / 1000 },
      ...(failure && { error: "command_" + failure }),
    });
  }
}

/** Pi yields at a command boundary. Persist the conversation separately
 * from transient tool calls, source excerpts and provider-native metadata. */
export async function answer(input: ConversationOptions) {
  const { signal, prompt, execution, startedAt = Date.now() } = input;
  const checkpoint = execution?.checkpoint;
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  const modelMs: number[] = [...(checkpoint?.timing.modelMs ?? [])];
  const timing: ConversationTiming = {
    firstVisibleMs: null,
    queueMs: input.queueMs,
    repository: input.repository?.metrics,
    firstReadMs: null,
    firstTokenMs: null,
    firstAnswerMs: null,
    ...checkpoint?.timing,
    modelMs,
  };
  const previous = previousEvidence(input);
  const repo = await repositoryTools(
    {
      ...input,
      previous,
      onRevision: async (revision) => {
        timing.resolutionMs ??= elapsed();
        await input.onRevision?.(revision);
      },
    },
    () => {
      timing.firstReadMs ??= elapsed();
    },
  );
  const { revision } = repo;
  const earlier = currentCitations(previous, revision);
  // The analyst answers once a turn, whichever run of it asked.
  const asked = timing.analystMs !== undefined;
  const turn = planTurn({ ...input, ...(asked && { analyst: undefined }) }, repo);
  const { prepare, calls } = turn;
  const progress: Progress = {
    batched: false,
    steered: input.execution?.checkpoint?.steered ?? false,
  };

  let finishReason: string | undefined;
  const options: ModelStepOptions = {
    model: input.model,
    system: "",
    signal,
    effort: input.effort,
    contextBudget: input.contextBudget,
    modelMs,
    onContext: input.onContext,
    onFinish: (reason) => {
      finishReason = reason;
    },
  };
  const incomplete = (message: string, code: AgentError["diagnostic"]) =>
    new AgentError("no_result", message, code, finishReason);
  const usage = checkpoint?.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  /** One word from the model about text of the user's. Undefined when it was cut off. */
  async function judge(rule: string, word: string, content: string) {
    return traced({ name: "Check what was asked for", type: "function" }, async (span) => {
      // One word, but thinking comes first. A check that was cut off says nothing.
      for (const limit of [4096, MAX_OUTPUT / 2]) {
        const response = await request(options, rule, [{ role: "user", content }], usage, limit);
        const message = await response.result();
        if (message.stopReason === "length") continue;
        const says = message.stopReason === "stop" && contentText(message.content).trim() === word;
        span.add({ facts: { word, says } });
        return says;
      }
      return undefined;
    });
  }
  const consent = consentOf(turn, progress, judge, () =>
    incomplete("The edit check was cut off.", "output_limit"),
  );
  // Set before anything is counted, so an older checkpoint without steps can be estimated.
  const editChecked = consent.edits !== undefined;

  const { reading, acting, writing, checklist } = turnTools(
    turn,
    progress,
    consent,
    timing,
    earlier,
  );
  const system = systemPrompt(turn, reading.length + acting.length > 0);
  options.system = system;
  const declarations: ToolSet = Object.create(null) as ToolSet;
  const tools = [...reading, ...acting].map((definition: AgentTool) =>
    declareTool(declarations, definition, async (toolCallId, args) => {
      const output = await definition.run(definition.schema.parse(args), toolCallId);
      return result(output.content, output.isError);
    }),
  );
  const actions = Object.fromEntries(acting.map(({ name }) => [name, declarations[name]!]));
  /** What the last step may still call. A turn in plan mode ends with a call, not with words. */
  const ending = turn.planning ? { [planTool]: declarations[planTool]! } : undefined;

  /**
   * What GitLab, Jira or the analyst say is authorized again only once the model is done. A turn that
   * asked one of them shows nothing until then.
   */
  const held = () =>
    timing.analystMs !== undefined ||
    [turn.gitlab, turn.jira].some((plugin) => typeof plugin === "object" && plugin.used);
  /** The same goes for other repositories, but only for text that shows as it is written. */
  const streams = () => turn.streams && !repo.discovery?.used && !held();

  const history: ChatMessage[] = transcript.parse(input.history ?? []);
  history.push({ role: "user", content: prompt });
  await repo.checkAccess();
  await compactHistory(options, history, usage, estimateContext(options, declarations, history));

  // The model's own messages from before the command it waited for, when this process
  // still has them. They hold what it read and why, which the store never keeps.
  const memory = revision ? execution?.memory?.take() : undefined;
  const kept =
    memory &&
    (memory.model === modelKey(options.model) ? memory.messages : portable(memory.messages));
  // Checking off a step can come in the same message, and was answered before the run stopped.
  const answered = kept?.at(-1)?.role === "tool" ? (kept.pop() as ToolModelMessage).content : [];
  const last = kept?.at(-1);
  const lastCalls =
    last?.role === "assistant" && typeof last.content !== "string"
      ? last.content.filter((part) => part.type === "tool-call")
      : [];
  const waiting = lastCalls.filter((part) => part.toolName !== checklistTool);
  const call = waiting.length === 1 ? waiting[0] : undefined;
  const waited = calls.at(-1);
  const push = execution?.push;
  let outcome: Outcome | undefined;
  if (turn.moveTo && call?.toolName === moveTool)
    // It asked to move, and this run started where it asked to go.
    outcome = { text: movedText(turnFacts(turn), repo.context) };
  else if (push && call?.toolCallId === push.toolCallId) outcome = pushText(push);
  else if (call && call.toolCallId === waited?.toolCallId)
    outcome = { text: receiptText(waited, call.toolName) };
  if (checkpoint) traceWaited(waited, push, call?.toolName);
  let messages: ModelMessage[];
  if (kept && call && outcome !== undefined) {
    const results = [...answered, ...toolResult(call.toolCallId, call.toolName, outcome).content];
    // One message answers every call of that step, in the order they were made.
    const content = lastCalls.flatMap(({ toolCallId }) =>
      results.filter((entry) => entry.type === "tool-result" && entry.toolCallId === toolCallId),
    );
    messages = [...kept, { role: "tool", content }];
  } else
    messages = [
      // The current message stays apart from the saved one, which keeps excerpts and images
      // out of the chat's history.
      ...history.slice(0, -1),
      requestMessage(requestText(turn), input.attachment),
      // Rebuild just the validated call and result pairs from the store.
      ...(revision ? [...calls, ...(push && "receipt" in push ? [push] : [])] : [])
        .toSorted((a, b) => a.completedAt - b.completedAt)
        .flatMap((receipt): ModelMessage[] => {
          const { toolCallId } = receipt;
          const [toolName, input, came] =
            "receipt" in receipt
              ? [offerName, pushedArguments(receipt), pushText(receipt)]
              : [
                  receiptTool(receipt),
                  receipt.edit ?? receipt.operation,
                  { text: receiptText(receipt) },
                ];
          return [
            { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName, input }] },
            toolResult(toolCallId, toolName, came),
          ];
        }),
    ];

  // A late edit still needs room to inspect the diff, run checks and report.
  // The allowance is shared across all handoffs, never renewed by another edit.
  const limit = calls.some((c) => c.edit && !c.result.failure)
    ? conversationLimits.afterEdit
    : conversationLimits.steps;
  // Only older checkpoints need an estimate. Exclude their known intent check.
  let steps =
    checkpoint?.steps ??
    Math.max(0, (checkpoint?.timing.modelMs?.length ?? 0) - Number(editChecked));
  let discarded = 0;
  /** The provider's count of a request, for each token estimated. Code holds more than prose. */
  let density = 1;
  let selecting = false;
  let reply: ReturnType<typeof splitReply> = { text: "" };

  /** Drops the oldest tool results once the request is too large, and reports its size. */
  async function fit(instructions: string, available: ToolSet | undefined) {
    const context = makeRoom(
      messages,
      () =>
        measureConversation(
          { ...options, system: instructions },
          available ?? {},
          messages,
          density,
        ),
      useSkillTool,
    );
    await input.onContext?.(context);
    if (context.used > context.limit)
      throw new AgentError(
        "no_result",
        "The question is too large for the model.",
        "context_limit",
      );
    return context;
  }

  /** One step of the model. Undefined: its output could not be used, and it was told why. */
  async function step() {
    signal.throwIfAborted();
    if (consent.broken) throw consent.broken;
    if (++steps > limit)
      throw new AgentError("max_turns", "Repository question exceeded the turn limit.");
    await repo.checkAccess();
    // Read guidance between model calls, including after a box checkpoint.
    if (steps > 1 || checkpoint) {
      const steering = await input.takeSteering?.();
      if (steering) {
        const { text, model, effort } = steering;
        if (model && modelKey(model) !== modelKey(options.model)) {
          messages = portable(messages);
          options.model = model;
          // It counts tokens in its own way.
          density = 1;
        }
        if (effort) options.effort = effort;
        progress.steered = true;
        messages.push({ role: "user", content: text + (checklist?.onSteering() ?? "") });
        history.push({ role: "user", content: text });
      }
    }
    const reminder = steps < limit && checklist?.reminder(messages);
    if (reminder) messages.push({ role: "user", content: reminder });
    // Reading has its own limit. Reaching it must not take away the edit it was for.
    const exhausted = steps < limit && repo.exhausted();
    const available =
      steps >= limit || !tools.length || (exhausted && !acting.length)
        ? ending
        : exhausted
          ? actions
          : declarations;
    const instructions =
      system +
      (tools.length && (!available || available === ending)
        ? available
          ? `\n\nThis is the last step. Call ${planTool} now with the plan that the evidence allows, and say in it what you could not check.`
          : "\n\nThis is the final response. No further tools are available. Answer from the evidence and identify any checks that did not run."
        : exhausted && available
          ? "\n\nThe reading limit for this reply is used up, so the tools that read and search files are gone. Finish the request with the remaining tools and the evidence you have. Say what you could not check."
          : "");
    let context = await fit(instructions, available);

    let output = "";
    let sent = 0;
    let shown = 0;
    async function flush(visible: string) {
      const chunk = visible.slice(sent);
      if (!chunk) return;
      signal.throwIfAborted();
      await input.onText(chunk);
      if (chunk.trim()) timing.firstVisibleMs ??= elapsed();
      sent = visible.length;
      shown = Date.now();
    }
    timing.firstAnswerMs = null;
    const before = messages.length;
    async function discard(code: keyof typeof UNUSABLE | "output_limit" | "incomplete_answer") {
      await writing?.settle();
      // Its tool calls were never run and its text is half a thought: neither may
      // look like something that happened.
      messages.length = before;
      const words = code === "unexpected_tool_call" && !available;
      // The last step is kept for the answer, which this one did not give.
      if (words && steps >= limit) steps--;
      if (++discarded > MAX_DISCARDED || steps >= limit)
        throw incomplete("The model could not finish a step.", code);
      const why =
        code === "incomplete_answer"
          ? "it ended without a word for the user. Write your answer to their message now."
          : words
            ? "it called a tool. No tools are available now. Answer in words from what you have, and say what is left undone."
            : [
                code === "output_limit"
                  ? "it reached the output limit before it was complete."
                  : UNUSABLE[code],
                "Nothing from it was applied. Continue the same request in smaller steps.",
                declarations.edit_files &&
                  "Send a small edit_files batch at a time. For a long file, create the first part, then extend it with replace.",
                writing &&
                  "For a long document, write the first part, then extend it with edit_document.",
                "Keep any written answer short.",
              ]
                .filter(Boolean)
                .join(" ");
      messages.push({ role: "user", content: STEP_DISCARDED + " " + why });
      return undefined;
    }
    const send = (): ReturnType<typeof request> =>
      request(
        options,
        instructions,
        messages,
        usage,
        outputRoom(context),
        available,
        async (delta) => {
          if (delta.trim()) timing.firstAnswerMs ??= elapsed();
          output += delta;
          if (streams() && (Date.now() - shown >= 60 || output.length - sent >= 1024))
            await flush(splitReply(output, false).text);
        },
        () => {
          timing.firstTokenMs ??= elapsed();
        },
        writing?.onInput,
        checklist?.onCall,
      ).catch(async (error: unknown) => {
        if (!(error instanceof ContextOverflow) || context.used >= context.limit) throw error;
        // It held more than estimated. Counted as full, it goes again without its oldest results.
        density *= context.limit / context.used;
        context = await fit(instructions, available);
        return send();
      });
    const response = await send().catch((error: unknown) => {
      const code = unusable(error);
      if (code) return code;
      throw error;
    });
    if (typeof response === "string") return discard(response);
    reply = turn.setup ? { text: output } : splitReply(output, true);
    if (streams()) await flush(reply.text);
    const { stopReason, content, usage: counted } = await response.result();
    density = Math.max(1, (density * (counted.input + counted.cacheRead)) / context.used);
    const text = reply.text.trim();
    if (stopReason === "length") return discard("output_limit");
    if (stopReason === "stop" && !text) return discard("incomplete_answer");
    if (stopReason !== "toolUse" && stopReason !== "stop")
      throw incomplete("The answer was incomplete.", "incomplete_answer");
    // What it says before tool calls stays beside the work. It may rest on what it read in other
    // repositories, so access to them is checked first, as it is before the answer.
    if (stopReason === "toolUse" && text && turn.notes && !held()) {
      await repo.checkAccess();
      await input.onNote?.(text.slice(0, 600));
    }
    // Checking off a step comes with the call that begins the next one, whatever that is.
    progress.batched =
      content.filter((part) => part.type === "toolCall" && part.name !== checklistTool).length > 1;
    return response;
  }

  await runAgentLoop(
    [{ role: "user", content: prompt, timestamp: Date.now() }],
    { messages: [], tools },
    {
      model: descriptor,
      convertToLlm: () => [],
      toolExecution: "parallel",
      async finishTurn({ toolResults }) {
        await writing?.settle();
        const target = selecting || progress.steered ? undefined : repo.discovery?.workIn;
        if (target && input.selectTarget) {
          selecting = true;
          if (await input.selectTarget(target)) return { action: "end" };
        }
        if ((prepare && progress.offer) || progress.plan) return { action: "end" };
        const waits = !!progress.pending || !!progress.moved || !!progress.publishing;
        // What the run stops for is answered once it goes on. A checklist beside it has its answer.
        const results = waits
          ? toolResults.filter((t) => t.toolName === checklistTool)
          : toolResults;
        if (results.length)
          messages.push({
            role: "tool",
            content: results.map((t) => ({
              type: "tool-result",
              toolCallId: t.toolCallId,
              toolName: t.toolName,
              output: { type: t.isError ? "error-text" : "text", value: contentText(t.content) },
            })),
          });
        return waits || !results.length ? { action: "end" } : undefined;
      },
    },
    () => {
      repo.checkReporting();
    },
    signal,
    async () => {
      for (;;) {
        const response = await step();
        if (response) return response;
      }
    },
  );
  signal.throwIfAborted();
  await repo.checkAccess();
  timing.repository =
    totalMetrics(
      [checkpoint?.timing.repository, ...repo.repositories.map(({ metrics }) => metrics)].filter(
        (metrics) => metrics !== undefined,
      ),
    ) ?? timing.repository;

  const { pending, moved, publishing, offer, plan, steered } = progress;
  // The turn is not over: it goes on with a receipt, in another repository or after its push.
  if (pending || moved || publishing) {
    execution?.memory?.keep({ messages, model: modelKey(options.model) });
    const unfinished = {
      usage,
      timing,
      revision,
      text: "",
      messages: history,
      citations: repo.evidence.slice(-64),
    };
    const editAllowed = consent.edits;
    return pending
      ? { ...unfinished, pending, moved: undefined, steps, editAllowed, steered }
      : { ...unfinished, pending: undefined, moved: { steps, editAllowed, steered }, publishing };
  }
  await checklist?.finish(reply.done);
  if (waited && timing.firstAnswerMs !== null)
    timing.afterExecutionMs = Math.max(0, startedAt + timing.firstAnswerMs - waited.completedAt);
  // Publication can only start after this turn commits. Never stream or persist
  // model claims about a request that the provider has not created yet.
  if (prepare && !steered) {
    reply = {
      text: offer
        ? `I’m committing this as “${offer.message.split("\n")[0]!}”.`
        : "I couldn’t write the commit message, so nothing was pushed.",
    };
    timing.firstAnswerMs = elapsed();
  }
  // The requester reads the plan itself. What it names is what the turn is based on.
  if (plan) {
    reply = { text: PLAN_READY, sources: plan.text };
    timing.firstAnswerMs = elapsed();
  }
  const { text, citations, references } = answerCitations(reply, repo, turn, earlier);
  history.push({
    role: "assistant",
    content: text,
    ...(revision && { revision, citations: references }),
  });
  timing.totalMs = elapsed();
  const workIn = repo.discovery?.workIn;
  // A later clarification can change the target or supersede the original request.
  const repeatable = !steered && prompt.length <= 20_000 && !input.attachment;
  const continues = workIn && repeatable;
  // Their own words choose a repository and allow an edit, so they are what goes on.
  // The button also comes with an answer that only says what is missing.
  const connect =
    progress.connect ??
    (turn.gitlab === "disconnected" && repo.disconnected() ? ("gitlab" as const) : undefined);
  const reconnects = connect && repeatable && input.requesterText === undefined;
  return {
    pending: undefined,
    moved: undefined,
    usage,
    timing,
    revision,
    text,
    messages: history,
    citations,
    plan,
    promptSuggestion: reply.promptSuggestion,
    ...(continues
      ? { workIn, continueRequest: prompt }
      : repo.discovery?.needsTarget && { chooseRepository: true as const }),
    ...(connect && { connect }),
    ...(reconnects && { continueRequest: prompt }),
    publicationOffer: prepare && steered ? undefined : offer,
  };
}

/** What the chat last looked at in the repository it works in, to start from. */
function previousEvidence(input: ConversationOptions):
  | {
      revision: NonNullable<ConversationOptions["previous"]>["revision"];
      citations: FileCitation[];
    }
  | undefined {
  const { execution } = input;
  const checkpoint = execution?.checkpoint;
  const push = execution?.push;
  const landed = push && "receipt" in push ? push.receipt : undefined;
  if (checkpoint && landed?.phase === "published" && landed.commit) {
    const { base, branch: ref, commit: sha } = landed;
    return {
      revision: { provider: base.provider, ref, sha },
      // The commit holds the files as they were read before the push.
      citations: checkpoint.citations.map((c) => (c.repository ? c : { ...c, sha })),
    };
  }
  const own = execution?.receipts.find((r) => r.turn === execution.turn && !r.elsewhere);
  const lastMessage: unknown = Array.isArray(input.history) ? input.history.at(-1) : undefined;
  const earlier =
    checkpoint && own
      ? { revision: own.revision, citations: checkpoint.citations }
      : (z
          .object({
            revision: repositoryRevisionSchema,
            citations: z.array(fileCitationSchema).max(64),
          })
          .safeParse(lastMessage).data ?? input.previous);
  // Work that moved here from another of the chat's repositories left no older revision behind.
  return input.contextRepositories?.some(
    (context) => context.revision?.sha === earlier?.revision.sha,
  )
    ? undefined
    : earlier;
}
