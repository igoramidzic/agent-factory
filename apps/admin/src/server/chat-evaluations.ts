/**
 * Holds test chats on this machine, in a process of its own that goes on for as long as some wait.
 * It starts a chat service for each, which a deployment has no place for.
 */

import { fileURLToPath } from "node:url";
import type { ChatModels } from "@af/admin-api";
import { envSchema } from "@af/core";
import { CLAUDE_CODE } from "@af/core/model-name";
import { databaseEnv, Process, sourceOf, type ProcessOptions } from "./process";
import type { Settings } from "./settings";
import { Worker } from "./worker";

const folder = fileURLToPath(new URL("../../../chat-evaluator", import.meta.url));

const modelSettings = envSchema
  .pick({ AF_AVAILABLE_MODELS: true, AF_DEFAULT_MODEL: true, AF_AUTHOR_MODEL: true })
  // Models of the Claude Code on this machine. Nothing but evaluations can use them.
  .extend({ AF_CLAUDE_CODE_MODELS: envSchema.shape.AF_AVAILABLE_MODELS });

export class ChatEvaluator extends Worker {
  constructor(
    settings: Settings,
    { env, command = [...sourceOf("src/main.ts"), "--waiting"], cwd = folder }: ProcessOptions,
  ) {
    const { AF_CHAT_EVALUATOR_DB_SCHEMA } = settings;
    const given = { ...databaseEnv(settings), AF_CHAT_EVALUATOR_DB_SCHEMA };
    super(new Process(given, { env, command, cwd }), {
      name: "evaluator of the chats",
      setting: "AF_CHAT_EVALUATOR_MAX",
      atOnce: 4,
    });
  }

  /** The models that `.env` names now. */
  models(): ChatModels {
    const {
      AF_AVAILABLE_MODELS: available,
      AF_CLAUDE_CODE_MODELS: claude,
      AF_DEFAULT_MODEL: first,
      AF_AUTHOR_MODEL: author,
    } = modelSettings.parse(this.process.settings());
    const all = [...available, ...claude.map((name) => CLAUDE_CODE + name)];
    return { available: all, usual: first ?? author };
  }
}
