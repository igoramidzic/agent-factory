import type { RepositoryTool, RepositoryToolActivity } from "../api-contract";
import type { ToolOutput } from "./loop";

export type Report = (activity: RepositoryToolActivity) => Promise<void> | void;
/** What the app shows of a call besides its name and how it went. */
type Shown = Pick<RepositoryToolActivity, "agent" | "document" | "memory">;
export type ReportedOutput = ToolOutput & Shown;

/**
 * Runs a call and shows it beside the work, from its start to how it ended. The model gets only
 * the content. `failed` is what it reads when the work could not be done at all.
 */
export async function reported(
  report: Report | undefined,
  call: { tool: RepositoryTool; toolCallId: string; summary: string },
  work: () => Promise<ReportedOutput>,
  failed: string | ((error: unknown) => string),
): Promise<ToolOutput> {
  const base = { ...call, toolCallId: call.toolCallId.slice(0, 200) || call.tool };
  const started = Date.now();
  await report?.({ ...base, phase: "started" });
  const { content, isError, ...shown } = await work().catch((error: unknown): ReportedOutput => ({
    content: typeof failed === "string" ? failed : failed(error),
    isError: true,
  }));
  await report?.({
    ...base,
    phase: "finished",
    durationMs: Math.max(0, Date.now() - started),
    isError: !!isError,
    // The first sentence says what went wrong. The rest is for the model.
    ...(isError && { error: content.split(". ")[0]!.slice(0, 300) }),
    ...shown,
  });
  return { content, ...(isError && { isError }) };
}
