import type { RepositoryTool, RepositoryToolActivity } from "../api-contract";
import { errorOutput, type ToolOutput } from "./loop";

export type Report = (activity: RepositoryToolActivity) => Promise<void> | void;
/** What the app shows of a call besides its name and how it went. */
type Shown = Pick<RepositoryToolActivity, "agent" | "document" | "memory" | "sources">;
export type ReportedOutput = ToolOutput & Shown;
type Call = { tool: RepositoryTool; toolCallId: string; summary: string };

/** The first sentence says what went wrong. The rest is for the model. */
const firstSentence = (content: string) => content.split(". ")[0]!;

/** Shows calls beside the work, each from its start to how it ended. */
export function shownCalls(report: Report | undefined, problem = firstSentence) {
  /** Calls that did not end yet, by when they began. */
  const open = new Map<string, { call: Call; started: number }>();
  const idOf = (toolCallId: string, tool: string) => toolCallId.slice(0, 200) || tool;

  /** The first time a call is seen counts, which can be while the model still writes it. */
  async function begin(given: Call, shown?: Shown) {
    const call = { ...given, toolCallId: idOf(given.toolCallId, given.tool) };
    if (open.has(call.toolCallId)) return;
    open.set(call.toolCallId, { call, started: Date.now() });
    await report?.({ ...call, phase: "started", ...shown });
  }
  async function end(id: string, { content, isError, ...shown }: ReportedOutput) {
    const began = open.get(id);
    if (!began) return;
    const { call, started } = began;
    open.delete(id);
    await report?.({
      ...call,
      phase: "finished",
      durationMs: Math.max(0, Date.now() - started),
      isError: !!isError,
      ...(isError && { error: problem(content).slice(0, 300) }),
      ...shown,
    });
  }
  return {
    begin,
    isOpen: (toolCallId: string, tool: string) => open.has(idOf(toolCallId, tool)),
    /**
     * Runs a call. The model gets only the content. `failed` is what it reads when the work could
     * not be done at all.
     */
    async run(
      call: Call,
      work: () => Promise<ReportedOutput>,
      failed: string | ((error: unknown) => string),
    ): Promise<ToolOutput> {
      await begin(call);
      const output = await work().catch((error: unknown): ReportedOutput =>
        errorOutput(typeof failed === "string" ? failed : failed(error)),
      );
      await end(idOf(call.toolCallId, call.tool), output);
      const { content, isError } = output;
      return { content, ...(isError && { isError }) };
    },
    /** Ends the lines of calls that never ran: cut off, unreadable or refused before they started. */
    settle: async () => {
      for (const id of [...open.keys()]) await end(id, errorOutput("This call was not completed."));
    },
  };
}

/** Runs one call and shows it. */
export const reported = (
  report: Report | undefined,
  ...call: Parameters<ReturnType<typeof shownCalls>["run"]>
) => shownCalls(report).run(...call);

/** Runs work one at a time, in the order it came: calls of one step can build on each other. */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work);
    last = next.catch(() => {});
    return next;
  };
}
