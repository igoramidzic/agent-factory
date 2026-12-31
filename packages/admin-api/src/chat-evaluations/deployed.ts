/** The evaluator where it runs beside the chats of a deployment, as `scripts/start.mjs` starts it. */

import { ChatCode, type CodeState } from "@af/chat-cases/code";
import type { ChatModels } from "./evaluations";
import type { ChatEvaluatorParts } from "./routes";

const ROLE = "chat-evaluator";

/** Undefined where the deployment does not run it. `roles`: what AF_START_ROLES says. */
export function deployedEvaluator(
  roles: string | undefined,
  models: () => ChatModels,
  code: ChatEvaluatorParts["code"] = new ChatCode(),
): ChatEvaluatorParts | undefined {
  if (!roles?.split(/[\s,]+/).includes(ROLE)) return;
  let state: Promise<CodeState | null> | undefined;
  return {
    models,
    code: {
      // What is deployed does not change while it runs, and reading all of it takes a moment.
      now: () => (state ??= code.now()),
      in: (revision) => code.in(revision),
      since: (revision) => code.since(revision),
    },
  };
}
