import * as core from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { executionWorker } from "../src/execution";

it.each([
  { policy: "allowed", configured: false, enabled: true, network: "bridge" },
  { policy: "mirror", configured: true, enabled: true, network: "bridge" },
  { policy: "disabled", configured: false, enabled: false, network: "bridge" },
  { policy: "isolated", configured: false, enabled: true, network: "none" },
])(
  "restricts mirrors and public downloads for commands and publication ($policy)",
  async ({ configured, enabled, network }) => {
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
      AF_PUBLIC_DEPENDENCIES: String(enabled),
      AF_SANDBOX_NETWORK: network,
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
      { dependencyAccess: "public" },
      {},
    ]) {
      const workspaceRoute = environment ? core.managedWorkspaceRoute : undefined;
      await worker.run(
        { taskId: "task", repo: {}, environment, workspaceRoute } as core.ExecutionClaim,
        signal,
      );
      await worker.publish(
        {
          repo: {},
          environment,
          workspaceRoute,
          action: { taskId: "task", phase: "preparing" },
        } as core.PublicationClaim,
        signal,
      );
      const downloads =
        enabled &&
        network !== "none" &&
        !configured &&
        (!environment || environment.dependencyAccess === "public");
      expect(execute.mock.lastCall![0].registry).toEqual(
        downloads ? expect.any(Object) : undefined,
      );
      expect(publish.mock.lastCall![0].registry).toBe(execute.mock.lastCall![0].registry);
      const allowed = configured && environment?.dependencyAccess !== "offline";
      expect(execute.mock.lastCall![0].mirror).toEqual(allowed ? expect.any(Function) : undefined);
      expect(publish.mock.lastCall![0].mirror).toBe(execute.mock.lastCall![0].mirror);
    }
  },
);
