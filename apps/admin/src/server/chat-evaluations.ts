/**
 * Holds test chats on this machine, in a process of its own that goes on for as long as some wait.
 * It starts a chat service for each, which a deployment has no place for.
 */

import { fileURLToPath } from "node:url";
import type { ChatModels } from "@af/admin-api";
import { envSchema } from "@af/core";
import { databaseEnv, Process, sourceOf, type ProcessOptions } from "./process";
import type { Settings } from "./settings";
import { Worker } from "./worker";

const folder = fileURLToPath(new URL("../../../chat-evaluator", import.meta.url));

const modelSettings = envSchema.pick({
  AF_AVAILABLE_MODELS: true,
  AF_DEFAULT_MODEL: true,
  AF_AUTHOR_MODEL: true,
});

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
    const settings = modelSettings.parse(this.process.settings());
    const { AF_AVAILABLE_MODELS: available, AF_AUTHOR_MODEL, AF_DEFAULT_MODEL } = settings;
    return { available, usual: AF_DEFAULT_MODEL ?? AF_AUTHOR_MODEL };
  }
}
