import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseWith } from "@af/admin-api/testing";
import type { CheckRunDetail, CheckRunner, CheckSetup } from "@af/admin-api";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { ChatChecks } from "../src/server/chat-checks";
import { loadSettings } from "../src/server/settings";
import { adminOn, emptyFolder } from "./server";

describe("the process that holds test chats", () => {
  it("offers the models that `.env` names now", () => {
    const cwd = emptyFolder();
    const settings = loadSettings({ DATABASE_URL: "postgres://af:hidden@db/x" });
    const checks = new ChatChecks(settings, { env: {}, cwd });
    expect(checks.models()).toEqual({ available: [], usual: "gemini-3-pro" });
    writeFileSync(join(cwd, ".env"), "AF_AVAILABLE_MODELS=a:one,b:two\nAF_DEFAULT_MODEL=b:two\n");
    expect(checks.models()).toEqual({ available: ["a:one", "b:two"], usual: "b:two" });
    writeFileSync(join(cwd, ".env"), "AF_CHAT_CHECKS_MAX=2\n");
    expect(checks.look()).toEqual({ running: false, atOnce: 2, said: null });
  });

  it.skipIf(!hasTestDatabase)(
    "makes its tables, works off a run and says what came of it",
    async () => {
      const { databaseUrl, close } = await databaseWith();
      const admin = adminOn(databaseUrl, {
        checks: new ChatChecks(loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent" }), {
          // Nothing of the `.env` on this machine may reach it: no key, and no sandbox.
          env: {
            ...(process.env as Record<string, string>),
            ANTHROPIC_API_KEY: "",
            AF_MODEL_PROVIDER: "anthropic",
            AF_AVAILABLE_MODELS: "",
            AF_DEFAULT_MODEL: "anthropic:one",
            AF_CHAT_SHELL: "false",
          },
        }),
      });
      onTestFinished(async () => {
        await admin.close();
        await close();
      });
      const { models } = await admin.get<CheckSetup>("/checks/setup");
      expect(models).toEqual(["anthropic:one"]);
      const input = { name: "", models, tests: ["fix-test"], tries: 1 };
      const { status, body } = await admin.ask("/checks", input);
      expect([status, body]).toMatchObject([201, {}]);
      const { id } = body as { id: string };
      const detail = () => admin.get<CheckRunDetail>(`/checks/${id}`);
      await expect
        .poll(async () => (await detail()).state, { timeout: 40_000, interval: 200 })
        .toBe("finished");
      expect(await detail()).toMatchObject({
        passed: false,
        rows: [{ id: "fix-test", cells: [{ state: "skipped" }] }],
      });
      await expect
        .poll(() => admin.checks.look().running, { timeout: 10_000, interval: 100 })
        .toBe(false);
      expect(await admin.get<CheckRunner>("/checks/runner")).toMatchObject({ state: "ready" });
    },
    90_000,
  );
});
