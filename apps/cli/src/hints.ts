import { shortId } from "@af/client";
import type { InputRequestDto } from "@af/core";

/** The exact command to run when the CLI cannot prompt. */
export function replyHint(input: InputRequestDto, taskId: string): string {
  const id = shortId(taskId);
  const how =
    input.kind === "escalation"
      ? `af reply ${id} 1   (or: af reply ${id} --fix <finding,...> --accept <finding,...>, --note "...")`
      : input.options.length > 0
        ? `af reply ${id} 1   (or free text, e.g. af reply ${id} "TLA/repo")`
        : `af reply ${id} "<answer>"`;
  return `Reply with: ${how}`;
}
