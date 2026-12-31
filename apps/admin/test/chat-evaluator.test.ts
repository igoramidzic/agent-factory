import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseWith } from "@af/admin-api/testing";
import type { ChatEvaluationDetail, ChatRunner, ChatSetup } from "@af/admin-api";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { ChatEvaluator } from "../src/server/chat-evaluations";
import { loadSettings } from "../src/server/settings";
import { adminOn, emptyFolder } from "./server";

describe("the process that evaluates the chats", () => {
  it("offers the models that `.env` names now", () => {
    const cwd = emptyFolder();
    const settings = loadSettings({ DATABASE_URL: "postgres://af:hidden@db/x" });
    const evaluator = new ChatEvaluator(settings, { env: {}, cwd });
    expect(evaluator.models()).toEqual({ available: [], usual: "gemini-3-pro" });
    writeFileSync(join(cwd, ".env"), "AF_AVAILABLE_MODELS=a:one,b:two\nAF_DEFAULT_MODEL=b:two\n");
    expect(evaluator.models()).toEqual({ available: ["a:one", "b:two"], usual: "b:two" });
    writeFileSync(join(cwd, ".env"), "AF_AVAILABLE_MODELS=a:one\nAF_CLAUDE_CODE_MODELS=two\n");
    expect(evaluator.models().available).toEqual(["a:one", "claude-code:two"]);
    writeFileSync(join(cwd, ".env"), "AF_CHAT_EVALUATOR_MAX=2\n");
    expect(evaluator.look()).toEqual({ running: false, atOnce: 2, said: null });
  });

  it.skipIf(!hasTestDatabase)(
    "makes its tables, works off an evaluation and says what came of it",
    async () => {
      const { databaseUrl, close } = await databaseWith();
      const admin = adminOn(databaseUrl, {
        evaluator: new ChatEvaluator(
          loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent" }),
          {
            // Nothing of the `.env` on this machine may reach it: no key, and no sandbox.
            env: {
              ...(process.env as Record<string, string>),
              ANTHROPIC_API_KEY: "",
              AF_MODEL_PROVIDER: "anthropic",
              AF_AVAILABLE_MODELS: "",
              AF_CLAUDE_CODE_MODELS: "",
              AF_DEFAULT_MODEL: "anthropic:one",
              AF_CHAT_SHELL: "false",
            },
          },
        ),
      });
      onTestFinished(async () => {
        await admin.close();
        await close();
      });
      const { available } = await admin.get<ChatSetup>("/chat-evaluations/setup");
      expect(available).toEqual(["anthropic:one"]);
      const { status, body } = await admin.ask("/chat-evaluations", {
        kind: "chats",
        name: "",
        model: "anthropic:one",
        person: null,
        judge: null,
        tests: ["fix-test"],
        tries: 1,
      });
      expect([status, body]).toMatchObject([201, {}]);
      const { id } = body as { id: string };
      const detail = () => admin.get<ChatEvaluationDetail>(`/chat-evaluations/${id}`);
      await expect
        .poll(async () => (await detail()).state, { timeout: 40_000, interval: 200 })
        .toBe("finished");
      expect(await detail()).toMatchObject({
        short: { passed: false },
        rows: [{ id: "fix-test", state: "skipped" }],
      });
      await expect
        .poll(() => admin.evaluator.look().running, { timeout: 10_000, interval: 100 })
        .toBe(false);
      expect(await admin.get<ChatRunner>("/chat-evaluations/runner")).toMatchObject({
        state: "ready",
      });
    },
    90_000,
  );
});
