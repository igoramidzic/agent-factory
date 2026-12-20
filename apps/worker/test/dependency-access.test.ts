import * as core from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { executionWorker } from "../src/execution";

it.each([true, false])(
  "restricts the dependency mirror per execution and publication claim (operator policy %s)",
  async (configured) => {
    // Stop at the pipeline boundary. Neither path should receive a mirror
    // reader on offline claims, even when the worker handles both modes.
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const execute = vi.spyOn(core, "executeCommand").mockResolvedValue({
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      warm: false,
      durationMs: 1,
      timing: {},
    });
    const publish = vi.spyOn(core, "publishDraft").mockResolvedValue(undefined);
    const env = core.loadEnv({
      AF_CONVERSATION_EXECUTION: "true",
      AF_CONVERSATION_EDITS: "true",
      AF_CONVERSATION_PUBLICATION: "true",
      ...(configured && { AF_PNPM_MIRROR_POLICY: "/unused/policy.json" }),
    });
    const worker = executionWorker(
      env,
      { executionUpdate: vi.fn(), publicationUpdate: vi.fn() } as unknown as core.RunnerStore,
      "worker",
      { id: "docker", create: vi.fn(), cleanup: vi.fn() },
      async () => null,
      new ScriptedModel(() => []),
    );
    onTestFinished(() => worker.close());
    const signal = new AbortController().signal;
    for (const environment of [
      undefined,
      { dependencyAccess: "offline" },
      { dependencyAccess: "approved" },
      {},
    ]) {
      const workspaceRoute = environment ? core.managedWorkspaceRoute : undefined;
      await worker.run(
        { taskId: "task", environment, workspaceRoute } as core.ExecutionClaim,
        signal,
      );
      await worker.publish(
        {
          environment,
          workspaceRoute,
          action: { taskId: "task", phase: "preparing" },
        } as core.PublicationClaim,
        signal,
      );
      const allowed = configured && environment?.dependencyAccess !== "offline";
      expect(execute.mock.lastCall![0].mirror).toEqual(allowed ? expect.any(Function) : undefined);
      expect(publish.mock.lastCall![0].mirror).toBe(execute.mock.lastCall![0].mirror);
    }
  },
);
