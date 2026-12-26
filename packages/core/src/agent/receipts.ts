import { boxExplanation, memoryKillExplanation, setupExplanation } from "../api-contract";
import type { ExecutionReceipt } from "../ports/execution";

/** The tool that a command or edit was asked for with, as far as its receipt can tell. */
export const receiptTool = ({ edit, baseline }: ExecutionReceipt) =>
  edit ? "edit_files" : baseline ? "compare_base" : "run_command";

/** What came of a command or edit, as the model reads it. `tool`: the one it called. */
export function receiptText(receipt: ExecutionReceipt, tool: string = receiptTool(receipt)) {
  const { edit, baseline, result } = receipt;
  const outcome =
    tool === "combine_changes" && !result.failure
      ? "Applied. Call combine_changes again with the same names to see what is left."
      : result.failure === "uncertain" && result.oomKilled
        ? memoryKillExplanation
        : result.failure === "infrastructure"
          ? boxExplanation(result.boxFailure)
          : result.failure === "setup"
            ? "Tests did not run. " + setupExplanation(result.setupFailure)
            : undefined;
  return JSON.stringify({
    repository: receipt.elsewhere,
    revision: receipt.revision,
    headSha: receipt.headSha,
    baseline,
    testedDigest: edit || baseline ? undefined : receipt.digest,
    ...result,
    outcome,
    ...(result.failure === "setup" && { durationMs: null }),
  });
}
